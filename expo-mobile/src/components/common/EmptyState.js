import React from 'react';
import { View } from 'react-native';
import Animated, { FadeIn, FadeOut, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';
import Ionicons from '@react-native-vector-icons/ionicons';
import { Text } from '@/components/ui';
import { useTheme } from '../../hooks/useTheme';
import { spacing, typography } from '../../theme/designSystem';

// Circle behind the empty-state glyph (72px).
const ICON_BADGE_SIZE = spacing.xl * 2 + spacing.xs;

// Skeleton placeholders mirror the text blocks they stand in for;
// their sizes are deliberately off-token.
const SKELETON_TITLE_HEIGHT = 28;    // page-title line
const SKELETON_TITLE_RADIUS = 8;
const SKELETON_META_HEIGHT = 16;     // secondary line (header meta, card row title)
const SKELETON_META_RADIUS = 6;
const SKELETON_HEADER_GAP = 8;       // space between the header block and the first card
const SKELETON_CAPTION_HEIGHT = 13;  // caption-sized lines inside cards
const SKELETON_BADGE_HEIGHT = 22;    // status-badge stand-in
const SKELETON_BADGE_WIDTH = 72;
const SKELETON_BADGE_RADIUS = 20;

/**
 * Reusable empty state component.
 */
const EmptyState = ({ icon = 'folder-open-outline', title = 'Nothing here', subtitle, style }) => {
  const { colors } = useTheme();

  return (
    <View
      className="items-center justify-center rounded-2xl border border-border bg-card p-10 gap-3"
      style={style}
      accessible
      accessibilityRole="summary"
    >
      <View className="rounded-full bg-primary-light items-center justify-center" style={{ width: ICON_BADGE_SIZE, height: ICON_BADGE_SIZE }}>
        <Ionicons name={icon} size={34} color={colors.primary} />
      </View>
      <Text className="text-base font-bold text-foreground text-center">{title}</Text>
      {subtitle ? (
        <Text style={typography.caption} className="text-muted-foreground text-center">{subtitle}</Text>
      ) : null}
    </View>
  );
};

/**
 * Animated pulsing skeleton block — use for loading placeholders.
 */
export const SkeletonBlock = ({ width = '100%', height = 16, borderRadius = 8, style }) => {
  const opacity = useSharedValue(0.45);

  React.useEffect(() => {
    opacity.value = withRepeat(
      withSequence(
        withTiming(1, { duration: 700 }),
        withTiming(0.45, { duration: 700 })
      ),
      -1,
      false
    );
  }, []);

  const animatedStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  // Layout animation on wrapper, opacity pulse on inner — same view triggers a Reanimated warning.
  return (
    <Animated.View
      entering={FadeIn.duration(180)}
      exiting={FadeOut.duration(140)}
      style={[{ width, height, borderRadius }, style]}
    >
      <Animated.View className="bg-border" style={[{ flex: 1, borderRadius }, animatedStyle]} />
    </Animated.View>
  );
};

/**
 * Full-screen skeleton loader for list-based screens.
 */
export const SkeletonList = ({ rows = 4, px = 16 }) => {
  return (
    <View className="flex-1 bg-background pt-5 gap-3" style={{ padding: px }}>
      <SkeletonBlock height={SKELETON_TITLE_HEIGHT} width="55%" borderRadius={SKELETON_TITLE_RADIUS} />
      <SkeletonBlock height={SKELETON_META_HEIGHT} width="35%" borderRadius={SKELETON_META_RADIUS} style={{ marginBottom: SKELETON_HEADER_GAP }} />
      {Array.from({ length: rows }).map((_, i) => (
        <View
          key={i}
          className="rounded-2xl border border-border bg-card p-4 gap-2.5"
        >
          <View className="flex-row justify-between items-center">
            <SkeletonBlock height={SKELETON_META_HEIGHT} width="60%" />
            <SkeletonBlock height={SKELETON_BADGE_HEIGHT} width={SKELETON_BADGE_WIDTH} borderRadius={SKELETON_BADGE_RADIUS} />
          </View>
          <SkeletonBlock height={SKELETON_CAPTION_HEIGHT} width="40%" />
          <SkeletonBlock height={SKELETON_CAPTION_HEIGHT} width="30%" />
        </View>
      ))}
    </View>
  );
};

export default EmptyState;
