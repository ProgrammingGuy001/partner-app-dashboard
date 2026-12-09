export const spacing = {
  xxs: 4,
  xs: 8,
  sm: 12,
  md: 16,
  lg: 24,
  xl: 32,
};

export const radii = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  pill: 999,
};

export const typography = {
  display: { fontSize: 34, lineHeight: 40, fontWeight: "800" },
  title1: { fontSize: 28, lineHeight: 34, fontWeight: "800" },
  title2: { fontSize: 22, lineHeight: 28, fontWeight: "800" },
  title3: { fontSize: 18, lineHeight: 24, fontWeight: "700" },
  body: { fontSize: 16, lineHeight: 23, fontWeight: "500" },
  bodyStrong: { fontSize: 16, lineHeight: 23, fontWeight: "700" },
  callout: { fontSize: 15, lineHeight: 21, fontWeight: "500" },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
  captionStrong: { fontSize: 13, lineHeight: 18, fontWeight: "700" },
  micro: { fontSize: 11, lineHeight: 15, fontWeight: "700" },
};

export const palette = {
  light: {
    primary: "#6b4b41",
    primaryDark: "#513830",
    primaryLight: "#f3ece9",
    primaryMuted: "#faf7f5",
    accent: "#c4af9e",
    accentLight: "#f5efe8",
    text: "#1a1614",
    textSecondary: "#57504b",
    textMuted: "#857c75",
    border: "#e8e4e0",
    borderStrong: "#d6d0ca",
    background: "#ffffff",
    surface: "#f7f6f4",
    surfaceAlt: "#f1eeeb",
    surfaceElevated: "#ffffff",
    danger: "#c0392b",
    success: "#27864a",
    warning: "#b47407",
    info: "#2f6f9f",
    overlay: "rgba(26, 20, 18, 0.45)",
    brandGradient: ["#4a332c", "#6b4b41", "#8a6357"],
  },
};

export const shadowTokens = {
  light: {
    // Quiet elevation: on a white canvas a heavy drop reads as dirt, not depth.
    sm: { boxShadow: "0 1px 2px rgba(26, 20, 18, 0.06)" },
    md: { boxShadow: "0 4px 12px rgba(26, 20, 18, 0.08)" },
    lg: { boxShadow: "0 12px 28px rgba(26, 20, 18, 0.10)" },
  },
};

export const hitSlop = { top: 8, right: 8, bottom: 8, left: 8 };
