import { useEffect } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import AppNavigator from './src/navigation/AppNavigator';
import { configureAI } from './src/services/acneDetection';
import { GOOGLE_VISION_API_KEY, GEMINI_API_KEY } from './src/config';
import { markLaunchSuccess } from './src/services/otaUpdate';
import { useCameraPermission } from 'react-native-vision-camera';

const VISION_KEY = GOOGLE_VISION_API_KEY;
const GEMINI_KEY = GEMINI_API_KEY;

export default function App() {
  const { hasPermission, requestPermission } = useCameraPermission();

  useEffect(() => {
    // Clear the OTA launch counter: this bundle started successfully.
    markLaunchSuccess();
    // Ask for camera permission right at app launch so the system dialog
    // appears early (camera screens also re-check when opened).
    if (!hasPermission) {
      requestPermission();
    }
    if (VISION_KEY) {
      configureAI({ preferredBackend: 'google_vision', googleVision: { apiKey: VISION_KEY } });
    } else if (GEMINI_KEY) {
      configureAI({ preferredBackend: 'google_gemini', googleGemini: { apiKey: GEMINI_KEY } });
    }
  }, []);

  return (
    <SafeAreaProvider>
      <AppNavigator />
    </SafeAreaProvider>
  );
}
