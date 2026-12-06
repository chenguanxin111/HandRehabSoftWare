/**
 * Main application shell for HandRehab2027 Web-Twin (M3 pure offline mobile loop).
 *
 * - Primary tabs (with bottom 3-tab bar): P01 康复首页 / P05a AI 康复助手 / P06 康复档案
 * - Immersive secondary pages (no bottom bar): P02 数字孪生训练 / P03 抓取苹果游戏 /
 *   P04 训练结算报告 / P05b 个性化方案详情
 * - Hash routing keeps the bundle 100% offline under Android WebViewAssetLoader.
 */

import { useState } from "react";

import { androidHostActions } from "./adapters/androidBridge";
import { FrameSourceProvider, useFrameSourceApi } from "./app/FrameSourceContext";
import { goBack, navigate, useHashRoute, type ParsedRoute } from "./app/routes";
import { BottomTabBar } from "./components/BottomTabBar";
import { OrchardHarvestGame } from "./games/OrchardHarvestGame";
import { ArchivePage } from "./pages/ArchivePage";
import { AssistantPage } from "./pages/AssistantPage";
import { HomePage } from "./pages/HomePage";
import { PlanDetailPage } from "./pages/PlanDetailPage";
import { SettlementReportPage } from "./pages/SettlementReportPage";
import { TwinLabPage } from "./pages/TwinLabPage";
import { TwinTrainingPage } from "./pages/TwinTrainingPage";
import { loadSelectedHand, saveSelectedHand } from "./training/baselineStore";
import type { TwinMode } from "./training/twinTypes";
import type { RehabPrescription, TrainingHand } from "./types/protocol";

export function App() {
  const route = useHashRoute();

  if (route.path === "/lab") {
    return <TwinLabPage onExit={() => navigate("/train", { replace: true })} />;
  }

  return (
    <FrameSourceProvider>
      <MobileShell route={route} />
    </FrameSourceProvider>
  );
}

function MobileShell({ route }: { route: ParsedRoute }) {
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

  const isDarkStage = route.path === "/twin" || route.path === "/game";
  const isSecondaryLight = route.path === "/report" || route.path === "/plan";

  const activeSource = source.localMockEnabled
    ? "mock_glove"
    : (source.bridgeState?.activeSource ?? "vision_rear");
  const cameraFacing = source.bridgeState?.cameraFacing ?? "rear";

  const selectVision = () => {
    if (source.localMockEnabled) source.setLocalMockEnabled(false);
    androidHostActions.setDataSource("vision");
  };

  const previewMock = () => {
    if (source.isAndroidHost) {
      androidHostActions.setDataSource("mock_glove");
    } else {
      source.setLocalMockPattern("fist");
      source.setLocalMockEnabled(true);
    }
    navigate(`/twin?mode=extension&entry=train&hand=${selectedHand}`);
  };

  return (
    <div className={`m-shell ${isDarkStage ? "theme-dark" : "theme-light"}`}>
      {route.path === "/twin" ? (
        <TwinTrainingPage
          entry={route.query.get("entry") === "assess" ? "assess" : "train"}
          initialMode={route.query.get("mode") === "pinch" ? "pinch" : "extension"}
          expectedHand={routeHand}
          onSwitchExpectedHand={(nextHand) => {
            handleSelectHand(nextHand);
            const entry = route.query.get("entry") === "assess" ? "assess" : "train";
            const mode = route.query.get("mode") === "pinch" ? "pinch" : "extension";
            navigate(`/twin?mode=${mode}&entry=${entry}&hand=${nextHand}`, {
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
      ) : route.path === "/game" ? (
        <OrchardHarvestGame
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
            onAskAssistant={() => navigate("/assistant", { replace: true })}
            onSavedToArchive={() => navigate("/archive", { replace: true })}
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
          <main className="m-page">
            {route.path === "/assistant" ? (
              <AssistantPage
                hand={selectedHand}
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
                onPreviewMock={previewMock}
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
