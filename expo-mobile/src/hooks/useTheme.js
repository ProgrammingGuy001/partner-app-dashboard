import { useMemo } from "react";
import { getColors } from "../util/constants";

/**
 * Returns the light theme used across the mobile app. NativeWind reads the same
 * values from global.css `:root`, so both sides stay in step.
 */
export const useTheme = () => {
  const colors = useMemo(() => getColors(), []);
  return {
    colors,
    colorScheme: "light",
    isDark: false,
  };
};
