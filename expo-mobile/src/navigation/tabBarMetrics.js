// Geometry of the floating bottom tab bar, shared between AppNavigator (which
// draws the bar) and ToastContext (which stacks toasts above it).
import { radii, spacing } from '../theme/designSystem';

// Horizontal inset of the floating bar from the screen edges.
export const TAB_BAR_MARGIN = spacing.md;

// The bar floats at max(safe-area bottom inset, this minimum gap).
export const TAB_BAR_BOTTOM_MIN = spacing.sm;

// Bar height: fits the icon box plus the label row (68px).
export const TAB_BAR_HEIGHT = spacing.xl * 2 + spacing.xxs;

// Corner radius midway between radii.xl and radii.xxl (22px).
export const TAB_BAR_RADIUS = (radii.xl + radii.xxl) / 2;
