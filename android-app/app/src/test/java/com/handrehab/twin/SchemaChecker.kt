package com.handrehab.twin

import org.json.JSONArray
import org.json.JSONObject

/**
 * 面向 `protocol/schema` 目录下 JSON Schema 所用子集的轻量校验器（仅测试使用）。
 * 支持 type / const / enum / required / properties / additionalProperties / items /
 * minItems / maxItems / minimum / maximum / minLength / maxLength / allOf(if-then)。
 */
object SchemaChecker {

    fun validate(schema: JSONObject, instanceValue: Any?, path: String = "$"): List<String> {
        val errors = mutableListOf<String>()

        schema.optJSONArray("allOf")?.let { rules ->
            for (i in 0 until rules.length()) {
                errors += validate(rules.getJSONObject(i), instanceValue, path)
            }
        }

        schema.optJSONObject("if")?.let { condition ->
            val then = schema.optJSONObject("then")
            if (then != null && validate(condition, instanceValue, path).isEmpty()) {
                errors += validate(then, instanceValue, path)
            }
        }

        val types = schema.opt("type")
        if (types is String && !matchesType(types, instanceValue)) {
            errors += "$path: expected type $types but was ${typeName(instanceValue)}"
        }
        if (types is JSONArray) {
            val allowed = (0 until types.length()).map { types.getString(it) }
            if (allowed.none { matchesType(it, instanceValue) }) {
                errors += "$path: expected one of $allowed but was ${typeName(instanceValue)}"
            }
        }

        schema.opt("const")?.let { constValue ->
            if (!jsonEquals(constValue, instanceValue)) {
                errors += "$path: expected const $constValue but was $instanceValue"
            }
        }
        schema.optJSONArray("enum")?.let { allowed ->
            val values = (0 until allowed.length()).map { allowed.get(it) }
            if (values.none { jsonEquals(it, instanceValue) }) {
                errors += "$path: value $instanceValue not in enum $values"
            }
        }

        if (instanceValue is Number) {
            schema.opt("minimum")?.let { min ->
                if (instanceValue.toDouble() < (min as Number).toDouble()) {
                    errors += "$path: ${instanceValue} < minimum $min"
                }
            }
            schema.opt("maximum")?.let { max ->
                if (instanceValue.toDouble() > (max as Number).toDouble()) {
                    errors += "$path: ${instanceValue} > maximum $max"
                }
            }
        }

        if (instanceValue is String) {
            schema.opt("minLength")?.let { if (instanceValue.length < (it as Number).toInt()) errors += "$path: too short" }
            schema.opt("maxLength")?.let { if (instanceValue.length > (it as Number).toInt()) errors += "$path: too long" }
        }

        if (instanceValue is JSONArray) {
            schema.opt("minItems")?.let { if (instanceValue.length() < (it as Number).toInt()) errors += "$path: too few items" }
            schema.opt("maxItems")?.let { if (instanceValue.length() > (it as Number).toInt()) errors += "$path: too many items" }
            schema.optJSONObject("items")?.let { itemSchema ->
                for (i in 0 until instanceValue.length()) {
                    errors += validate(itemSchema, instanceValue.get(i), "$path[$i]")
                }
            }
        }

        if (instanceValue is JSONObject) {
            schema.optJSONArray("required")?.let { required ->
                for (i in 0 until required.length()) {
                    val key = required.getString(i)
                    if (!instanceValue.has(key)) errors += "$path: missing required key '$key'"
                }
            }
            val properties = schema.optJSONObject("properties")
            if (properties != null) {
                for (key in instanceValue.keys()) {
                    val propertySchema = properties.optJSONObject(key)
                    if (propertySchema != null) {
                        errors += validate(propertySchema, instanceValue.get(key), "$path.$key")
                    } else if (schema.optBoolean("additionalProperties", true).not()) {
                        errors += "$path: additional property '$key' not allowed"
                    }
                }
            }
        }

        return errors
    }

    private fun matchesType(type: String, value: Any?): Boolean = when (type) {
        "object" -> value is JSONObject
        "array" -> value is JSONArray
        "string" -> value is String
        "integer" -> (value is Number && value.toDouble() == value.toDouble().toLong().toDouble())
        "number" -> value is Number
        "boolean" -> value is Boolean
        "null" -> value == JSONObject.NULL
        else -> true
    }

    private fun typeName(value: Any?): String = when (value) {
        is JSONObject -> "object"
        is JSONArray -> "array"
        is String -> "string"
        is Number -> "number"
        is Boolean -> "boolean"
        JSONObject.NULL -> "null"
        else -> value?.javaClass?.simpleName ?: "null"
    }

    private fun jsonEquals(a: Any?, b: Any?): Boolean {
        if (a is Number && b is Number) return a.toDouble() == b.toDouble()
        return a == b
    }
}
