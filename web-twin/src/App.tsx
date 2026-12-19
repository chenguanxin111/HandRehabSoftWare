/**
 * Main application shell for HandRehab2027 Web-Twin (M3 pure offline mobile loop).
 *
 * - Primary tabs (with bottom 3-tab bar): P01 康复首页 / P05a AI 康复助手 / P06 康复档案
 * - Immersive secondary pages (no bottom bar): P02 数字孪生训练 / P03 抓取苹果游戏 /
 *   P04 训练结算报告 / P05b 个性化方案详情
 * - Hash routing keeps the bundle 100% offline under Android WebViewAssetLoader.
 */

import { useEffect, useState } from "react";

import { androidHostActions } from "./adapters/androidBridge";
import { loginWithBackend, logoutFromBackend } from "./adapters/backendClient";
import { FrameSourceProvider, useFrameSourceApi } from "./app/FrameSourceContext";
import { goBack, navigate, useHashRoute, type ParsedRoute } from "./app/routes";
import { BottomTabBar } from "./components/BottomTabBar";
import { SideNavRail } from "./components/SideNavRail";
import { OrchardHarvestGame } from "./games/OrchardHarvestGame";
import { TableTennisGame } from "./games/TableTennisGame";
import { ArchivePage } from "./pages/ArchivePage";
import { AssistantPage } from "./pages/AssistantPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { PlanDetailPage } from "./pages/PlanDetailPage";
import { SettlementReportPage } from "./pages/SettlementReportPage";
import { TwinLabPage } from "./pages/TwinLabPage";
import { TwinTrainingPage } from "./pages/TwinTrainingPage";
import {
  clearAuthSession,
  loadAuthSession,
  migrateLegacyDataToPatient01,
  saveAuthSession,
  verifyOfflineAccount,
  type AuthSession,
} from "./storage/authStore";
import { syncAllForCurrentUser } from "./storage/cloudSync";
import { loadSelectedHand, saveSelectedHand } from "./training/baselineStore";
import type { FourFinger } from "./training/fingerMetrics";
import type { TwinMode } from "./training/twinTypes";
import type { RehabPrescription, TrainingHand } from "./types/protocol";

export function App() {
  const route = useHashRoute();
  const [auth, setAuth] = useState<AuthSession | null>(() => {
    // 先将未分账号前的本地历史康复数据一次性归入 patient01
    migrateLegacyDataToPatient01();
    return loadAuthSession();
  });

  // 登录、切换账号或断网恢复联网时，静默执行双向档案同步（支撑换机秒恢复与离线补传）
  useEffect(() => {
    if (!auth) return;
    void syncAllForCurrentUser();
    const handleOnline = () => {
      void syncAllForCurrentUser();
    };
    window.addEventListener("online", handleOnline);
    return () => window.removeEventListener("online", handleOnline);
  }, [auth]);

  if (route.path === "/lab") {
    return <TwinLabPage onExit={() => navigate("/train", { replace: true })} />;
  }

  const handleLogout = () => {
    const token = auth?.token ?? "";
    clearAuthSession();
    setAuth(null);
    if (token) void logoutFromBackend(token);
    navigate("/train", { replace: true });
  };

  const handleQuickSwitchUser = async (username: string) => {
    if (auth?.user.username === username) return;
    const prevToken = auth?.token ?? "";
    const cloud = await loginWithBackend(username, "123456");
    let nextSession: AuthSession | null = null;
    if (cloud.ok) {
      nextSession = {
        token: cloud.token,
        user: cloud.user,
        loginMode: "cloud",
        loggedInAt: Date.now(),
      };
    } else {
      const offline = verifyOfflineAccount(username, "123456");
      if (offline) {
        nextSession = {
          token: `offline_${offline.userId}_${Date.now()}`,
          user: offline,
          loginMode: "offline",
          loggedInAt: Date.now(),
        };
      }
    }
    if (!nextSession) return;
    if (prevToken) void logoutFromBackend(prevToken);
    saveAuthSession(nextSession);
    setAuth(nextSession);
    navigate("/train", { replace: true });
  };

  if (!auth) {
    return (
      <div className="m-shell theme-light">
        <LoginPage
          onLoggedIn={(session) => {
            setAuth(session);
            navigate("/train", { replace: true });
          }}
        />
      </div>
    );
  }

  return (
    <FrameSourceProvider>
      <MobileShell
        key={auth.user.userId}
        route={route}
        auth={auth}
        onSwitchUser={handleQuickSwitchUser}
        onLogout={handleLogout}
      />
    </FrameSourceProvider>
  );
}

function MobileShell({
  route,
  auth,
  onSwitchUser,
  onLogout,
}: {
  route: ParsedRoute;
  auth: AuthSession;
  onSwitchUser: (username: string) => Promise<void>;
  onLogout: () => void;
}) {
  const source = useFrameSourceApi();
  const [draftPlan, setDraftPlan] = useState<RehabPrescription | null>(null);
  const [selectedHand, setSelectedHand] = useState<TrainingHand>(() =>
    loadSelectedHand()
  );

  const handleSelectHand = (hand: TrainingHand) => {
    saveSelectedHand(hand);
    setSelectedHand(hand);
  };

  const routeHand: TrainingHand =
    route.query.get("hand") === "left"
      ? "left"
      : route.query.get("hand") === "right"
        ? "right"
        : selectedHand;

  const isDarkStage =
    route.path === "/twin" ||
    route.path === "/game" ||
    route.path === "/table-tennis" ||
    route.path === "/glove-preview";
  const isSecondaryLight = route.path === "/report" || route.path === "/plan";

  const activeSource = source.localMockEnabled
    ? "mock_glove"
    : (source.bridgeState?.activeSource ?? "vision_rear");
  const cameraFacing = source.bridgeState?.cameraFacing ?? "rear";

  const { localMockEnabled, setLocalMockEnabled } = source;
  useEffect(() => {
    if (isDarkStage || activeSource !== "mock_glove") return;
    if (localMockEnabled) setLocalMockEnabled(false);
    else androidHostActions.setDataSource("vision");
  }, [isDarkStage, activeSource, localMockEnabled, setLocalMockEnabled]);

  const selectVision = () => {
    if (source.localMockEnabled) source.setLocalMockEnabled(false);
    androidHostActions.setDataSource("vision");
  };

  const openGlovePreview = () => {
    // 切换至手套模式：直接进入统一双栏训练页的 v1.0 手套预览
    if (source.localMockEnabled) source.setLocalMockEnabled(false);
    navigate(`/twin?mode=glove&hand=${selectedHand}`);
  };

  const rawFinger = Number(route.query.get("finger"));
  const routeFinger: FourFinger =
    rawFinger === 2 || rawFinger === 3 || rawFinger === 4 ? rawFinger : 1;
  const routeTwinMode: TwinMode =
    route.query.get("mode") === "pinch"
      ? "pinch"
      : route.query.get("mode") === "single_finger"
        ? "single_finger"
        : "extension";

  const isGlovePreviewRoute =
    route.path === "/glove-preview" ||
    (route.path === "/twin" && route.query.get("mode") === "glove");

  return (
    <div className={`m-shell ${isDarkStage ? "theme-dark" : "theme-light"}`}>
      {isGlovePreviewRoute || route.path === "/twin" ? (
        <TwinTrainingPage
          key={`${routeHand}_${isGlovePreviewRoute ? "glove" : routeTwinMode}_${routeFinger}`}
          entry={route.query.get("entry") === "assess" ? "assess" : "train"}
          initialMode={routeTwinMode}
          initialFinger={routeFinger}
          glovePreview={isGlovePreviewRoute}
          expectedHand={routeHand}
          onSwitchExpectedHand={(nextHand) => {
            handleSelectHand(nextHand);
            if (isGlovePreviewRoute) {
              navigate(`/twin?mode=glove&hand=${nextHand}`, { replace: true });
              return;
            }
            const entry = route.query.get("entry") === "assess" ? "assess" : "train";
            const fingerSuffix =
              routeTwinMode === "single_finger" ? `&finger=${routeFinger}` : "";
            navigate(
              `/twin?mode=${routeTwinMode}&entry=${entry}&hand=${nextHand}${fingerSuffix}`,
              { replace: true }
            );
          }}
          onSwitchTargetFinger={(nextFinger) => {
            const entry = route.query.get("entry") === "assess" ? "assess" : "train";
            navigate(
              `/twin?mode=single_finger&entry=${entry}&hand=${routeHand}&finger=${nextFinger}`,
              { replace: true }
            );
          }}
          onSwitchToTableTennis={(targetHand, targetFinger) => {
            navigate(`/table-tennis?hand=${targetHand}&finger=${targetFinger}`, {
              replace: true,
            });
          }}
          onBack={() => goBack("/train")}
          onStartTraining={() =>
            navigate(`/twin?mode=extension&entry=train&hand=${routeHand}`, {
              replace: true,
            })
          }
          onCompleteToReport={() => navigate("/report", { replace: true })}
        />
      ) : route.path === "/table-tennis" ? (
        <TableTennisGame
          key={`tt_${routeHand}_${routeFinger}`}
          expectedHand={routeHand}
          targetFinger={routeFinger}
          onSwitchExpectedHand={(nextHand) => {
            handleSelectHand(nextHand);
            navigate(`/table-tennis?hand=${nextHand}&finger=${routeFinger}`, {
              replace: true,
            });
          }}
          onSwitchTargetFinger={(nextFinger) => {
            navigate(`/table-tennis?hand=${routeHand}&finger=${nextFinger}`, {
              replace: true,
            });
          }}
          onSwitchToGuided={(targetHand, targetFinger) => {
            navigate(
              `/twin?mode=single_finger&entry=train&hand=${targetHand}&finger=${targetFinger}`,
              { replace: true }
            );
          }}
          onBack={() => goBack("/train")}
          onCompleteToReport={() => navigate("/report", { replace: true })}
        />
      ) : route.path === "/game" ? (
        <OrchardHarvestGame
          key={routeHand}
          expectedHand={routeHand}
          onSwitchExpectedHand={(nextHand) => {
            handleSelectHand(nextHand);
            navigate(`/game?hand=${nextHand}`, { replace: true });
          }}
          onBack={() => goBack("/train")}
          onCompleteToReport={() => navigate("/report", { replace: true })}
        />
      ) : isSecondaryLight ? (
        route.path === "/report" ? (
          <SettlementReportPage
            onBack={() => navigate("/train", { replace: true })}
            onAskAssistant={(hand) => {
              handleSelectHand(hand);
              navigate("/assistant?review=1", { replace: true });
            }}
            onSavedToArchive={() => navigate("/archive", { replace: true })}
            onSaveAndContinue={(nextStep, hand) => {
              handleSelectHand(hand);
              if (nextStep === "orchard") {
                navigate(`/game?hand=${hand}`, { replace: true });
              } else {
                navigate(`/twin?mode=${nextStep}&entry=train&hand=${hand}`, {
                  replace: true,
                });
              }
            }}
          />
        ) : (
          <PlanDetailPage
            draft={draftPlan}
            hand={selectedHand}
            onBack={() => goBack("/assistant")}
            onAdopted={() => {
              setDraftPlan(null);
              navigate("/train", { replace: true });
            }}
            onStartActivity={(kind) => {
              if (kind === "orchard") {
                navigate(`/game?hand=${selectedHand}`);
              } else {
                navigate(`/twin?mode=${kind}&entry=train&hand=${selectedHand}`);
              }
            }}
          />
        )
      ) : (
        <>
          <SideNavRail
            active={
              route.path === "/assistant" || route.path === "/archive"
                ? route.path
                : "/train"
            }
            onSelect={(path) => navigate(path, { replace: true })}
          />
          <main className="m-page">
            {route.path === "/assistant" ? (
              <AssistantPage
                reviewOnOpen={route.query.get("review") === "1"}
                hand={selectedHand}
                currentUser={auth.user}
                onLogout={onLogout}
                onSelectHand={handleSelectHand}
                onOpenPlanDetail={(draft) => {
                  setDraftPlan(draft ?? null);
                  navigate("/plan");
                }}
                onStartAssessment={() =>
                  navigate(`/twin?entry=assess&hand=${selectedHand}`)
                }
              />
            ) : route.path === "/archive" ? (
              <ArchivePage
                currentUser={auth.user}
                loginMode={auth.loginMode}
                onSwitchUser={onSwitchUser}
                onLogout={onLogout}
                onStartTraining={() =>
                  navigate(`/twin?mode=extension&entry=train&hand=${selectedHand}`)
                }
              />
            ) : (
              <HomePage
                activeSource={activeSource}
                cameraFacing={cameraFacing}
                selectedHand={selectedHand}
                onSelectHand={handleSelectHand}
                onStartTraining={(mode: TwinMode) =>
                  navigate(`/twin?mode=${mode}&entry=train&hand=${selectedHand}`)
                }
                onStartGame={() => navigate(`/game?hand=${selectedHand}`)}
                onAssess={() => navigate(`/twin?entry=assess&hand=${selectedHand}`)}
                onSelectVision={selectVision}
                onPreviewMock={openGlovePreview}
              />
            )}
          </main>
          <BottomTabBar
            active={
              route.path === "/assistant" || route.path === "/archive"
                ? route.path
                : "/train"
            }
            onSelect={(path) => navigate(path, { replace: true })}
          />
        </>
      )}
    </div>
  );
}

export default App;
