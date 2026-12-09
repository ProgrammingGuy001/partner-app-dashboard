import React from 'react';
import { View } from 'react-native';
import Ionicons from '@react-native-vector-icons/ionicons';
import Animated, { FadeInDown, FadeOutUp } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/ui';
import { useNetworkStatus } from '../../hooks/useNetworkStatus';
import { useTheme } from '../../hooks/useTheme';
import { spacing, typography } from '../../theme/designSystem';

const OfflineBanner = () => {
  const { isOnline, isChecking } = useNetworkStatus();
  const { colors } = useTheme();
  // Rendered above the navigator, so it owns the top of the screen: extend the
  // warning background under the status bar/notch and keep the text below it.
  const insets = useSafeAreaInsets();

  if (isOnline || isChecking) return null;

  return (
    <Animated.View
      entering={FadeInDown.duration(300)}
      exiting={FadeOutUp.duration(300)}
      className="flex-row items-center justify-center gap-2 bg-warning px-4 pb-2.5"
      style={{ paddingTop: insets.top + spacing.xs }}
    >
      <Ionicons name="cloud-offline-outline" size={18} color={colors.primaryForeground} />
      <Text className="font-semibold" style={{ fontSize: typography.caption.fontSize, lineHeight: typography.caption.lineHeight, color: colors.primaryForeground }}>
        You're offline. Some features may be unavailable.
      </Text>
    </Animated.View>
  );
};

export default OfflineBanner;
