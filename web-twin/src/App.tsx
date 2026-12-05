/**
 * Main application shell for HandRehab2027 Web-Twin (M2 mobile-first).
 *
 * - Phone shell: P01 康复首页 / P02 数字孪生训练 / 占位 Tab，底部 3 Tab 导航。
 * - Hash routing keeps the bundle fully offline under Android WebViewAssetLoader.
 * - The M1 developer lab (debug drawer, pairing, replay) is reachable via the `ⓘ` sheet.
 */

import { androidHostActions } from "./adapters/androidBridge";
import { FrameSourceProvider, useFrameSourceApi } from "./app/FrameSourceContext";
import { goBack, navigate, useHashRoute, type ParsedRoute } from "./app/routes";
import { BottomTabBar } from "./components/BottomTabBar";
import { HomePage } from "./pages/HomePage";
import { PlaceholderPage } from "./pages/PlaceholderPage";
import { TwinLabPage } from "./pages/TwinLabPage";
import { TwinTrainingPage } from "./pages/TwinTrainingPage";
import type { TwinMode } from "./training/twinTypes";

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
  const immersive = route.path === "/twin";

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
    navigate("/twin?mode=extension&entry=train");
  };

  return (
    <div className={`m-shell ${immersive ? "theme-dark" : "theme-light"}`}>
      {route.path === "/twin" ? (
        <TwinTrainingPage
          entry={route.query.get("entry") === "assess" ? "assess" : "train"}
          initialMode={route.query.get("mode") === "pinch" ? "pinch" : "extension"}
          onBack={() => goBack("/train")}
          onStartTraining={() =>
            navigate("/twin?mode=extension&entry=train", { replace: true })
          }
        />
      ) : (
        <>
          <main className="m-page">
            {route.path === "/assistant" || route.path === "/archive" ? (
              <PlaceholderPage tab={route.path} />
            ) : (
              <HomePage
                activeSource={activeSource}
                cameraFacing={cameraFacing}
                onStartTraining={(mode: TwinMode) =>
                  navigate(`/twin?mode=${mode}&entry=train`)
                }
                onAssess={() => navigate("/twin?entry=assess")}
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
