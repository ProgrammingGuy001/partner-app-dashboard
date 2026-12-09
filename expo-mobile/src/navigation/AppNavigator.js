import React, { useEffect } from 'react';
import { View } from 'react-native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import Ionicons from '@react-native-vector-icons/ionicons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import ErrorBoundary from '../components/common/ErrorBoundary';
import { authApi } from '../api/authApi';
import LoginScreen from '../screens/auth/LoginScreen';
import RegisterScreen from '../screens/auth/RegisterScreen';
import OTPScreen from '../screens/auth/OTPScreen';
import DashboardScreen, { CheckInScreen } from '../screens/dashboard/DashboardScreen';
import JobDetailScreen from '../screens/dashboard/JobDetailScreen';
import VerificationScreen from '../screens/verification/VerificationScreen';
import PendingApprovalScreen from '../screens/verification/PendingApprovalScreen';
import ChecklistScreen from '../screens/checklist/ChecklistScreen';
import SiteRequisiteScreen from '../screens/requisite/SiteRequisiteScreen';
import BucketScreen from '../screens/requisite/BucketScreen';
import ReviewScreen from '../screens/requisite/ReviewScreen';
import SubmitScreen from '../screens/requisite/SubmitScreen';
import HistoryScreen from '../screens/requisite/HistoryScreen';
import AccountScreen from '../screens/account/AccountScreen';
import SiteGRNScreen from '../screens/grn/SiteGRNScreen';
import RosterScreen from '../screens/roster/RosterScreen';
import SplashScreen from '../screens/SplashScreen';
import NotFoundScreen from '../screens/NotFoundScreen';
import { useAuthStore } from '../store/authStore';
import { useVerificationStore } from '../store/verificationStore';
import { useTheme } from '../hooks/useTheme';
import { ROUTES, STORAGE_KEYS } from '../util/constants';
import { logger } from '../util/helpers';
import * as SecureStore from '../util/secureStore';
import { Button } from '@/components/ui/button';
import { radii, spacing, typography } from '../theme/designSystem';
import { TAB_BAR_BOTTOM_MIN, TAB_BAR_HEIGHT, TAB_BAR_MARGIN, TAB_BAR_RADIUS } from './tabBarMetrics';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

// Stack header title: midway between body (16) and title3 (18).
const HEADER_TITLE_SIZE = (typography.body.fontSize + typography.title3.fontSize) / 2;

// Square box around each tab icon — fits the 24px glyph plus the active-dot overhang.
const TAB_ICON_BOX = spacing.xl + spacing.xs;

// Tab configuration: icon names (inactive / active), label
const TAB_CONFIG = {
  [ROUTES.DASHBOARD]: { inactive: 'home-outline', active: 'home', label: 'Home' },
  [ROUTES.CHECK_IN]: { inactive: 'camera-outline', active: 'camera', label: 'Check in/out' },
  [ROUTES.SITE_REQUISITE]: { inactive: 'construct-outline', active: 'construct', label: 'Order materials' },
  [ROUTES.ACCOUNT]: { inactive: 'ellipsis-horizontal-circle-outline', active: 'ellipsis-horizontal-circle', label: 'More' },
};

// Reachable from More, not shown in the bar.
const hiddenTab = { tabBarItemStyle: { display: 'none' } };

const MainTabs = () => {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const tabBottom = Math.max(insets.bottom, TAB_BAR_BOTTOM_MIN);

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarActiveTintColor: colors.primary,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarShowLabel: true,
        tabBarLabelStyle: {
          fontSize: typography.caption.fontSize,
          lineHeight: typography.caption.lineHeight,
          fontWeight: typography.captionStrong.fontWeight,
          letterSpacing: 0,
          marginTop: 0,
          marginBottom: 0,
        },
        tabBarStyle: {
          position: 'absolute',
          bottom: tabBottom,
          left: TAB_BAR_MARGIN,
          right: TAB_BAR_MARGIN,
          backgroundColor: colors.surface,
          borderRadius: TAB_BAR_RADIUS,
          height: TAB_BAR_HEIGHT,
          paddingTop: spacing.sm,
          paddingBottom: spacing.xs,
          borderTopWidth: 0,
          ...colors.shadowMd,
          borderWidth: 1,
          borderColor: colors.border,
        },
        tabBarButton: (props) => (
          <Button
            {...props}
            variant="ghost"
            className="h-auto flex-1 rounded-none"
          />
        ),
        tabBarIcon: ({ color, focused }) => {
          const cfg = TAB_CONFIG[route.name];
          const iconName = focused ? cfg?.active : cfg?.inactive;

          return (
            <View style={{
              alignItems: 'center',
              justifyContent: 'center',
              height: TAB_ICON_BOX,
              width: TAB_ICON_BOX,
            }}>
              {focused && (
                <View style={{
                  position: 'absolute',
                  top: -spacing.xs,
                  width: spacing.md,
                  height: spacing.xxs,
                  backgroundColor: colors.primary,
                  borderRadius: radii.pill,
                }} />
              )}
              <Ionicons
                name={iconName || 'ellipse-outline'}
                size={24}
                color={color}
              />
            </View>
          );
        },
      })}
    >
      <Tab.Screen
        name={ROUTES.DASHBOARD}
        component={DashboardScreen}
        options={{ title: TAB_CONFIG[ROUTES.DASHBOARD].label }}
      />
      <Tab.Screen
        name={ROUTES.CHECK_IN}
        component={CheckInScreen}
        options={{ title: TAB_CONFIG[ROUTES.CHECK_IN].label }}
      />
      <Tab.Screen
        name={ROUTES.SITE_REQUISITE}
        component={SiteRequisiteScreen}
        options={{ title: TAB_CONFIG[ROUTES.SITE_REQUISITE].label }}
      />
      <Tab.Screen
        name={ROUTES.ACCOUNT}
        component={AccountScreen}
        options={{ title: TAB_CONFIG[ROUTES.ACCOUNT].label }}
      />
      <Tab.Screen name={ROUTES.ROSTER} component={RosterScreen} options={hiddenTab} />
      <Tab.Screen name={ROUTES.SITE_GRN} component={SiteGRNScreen} options={hiddenTab} />
    </Tab.Navigator>
  );
};

const isUserFullyVerified = (user) => {
  if (!user) return false;
  return (
    user.is_verified === true &&
    user.is_pan_verified === true &&
    user.is_bank_details_verified === true &&
    user.is_id_verified === true
  );
};

const isUserSelfVerified = (user) => {
  if (!user) return false;
  // User has completed all self-verification steps (phone, PAN, bank)
  return (
    user.is_verified === true &&
    user.is_pan_verified === true &&
    user.is_bank_details_verified === true
  );
};

const AppNavigator = () => {
  const { user, isAuthenticated, isAuthResolved, setUser, clearAuth, setAuthResolved } = useAuthStore();
  const isDocumentUploaded = useVerificationStore((state) => state.isDocumentUploaded);
  const { colors } = useTheme();

  useEffect(() => {
    let mounted = true;
    let timeoutId;

    const hydrateSession = async () => {
      logger.info('AppNavigator', 'Starting session hydration');
      try {
        // Safety timeout: if nothing happens in 15 seconds, force resolve
        timeoutId = setTimeout(() => {
          if (mounted) {
            logger.warn('AppNavigator', '⏰ Session hydration timeout - forcing resolution');
            useAuthStore.getState().setAuthResolved(true);
          }
        }, 15000);

        logger.info('AppNavigator', 'Checking for auth token');
        const token = await SecureStore.getItemAsync(STORAGE_KEYS.AUTH_TOKEN);
        logger.info('AppNavigator', `Token check: ${token ? 'EXISTS' : 'NONE'}`);

        if (!mounted) return; // Component unmounted

        // No token at all — go straight to login
        if (!token) {
          logger.info('AppNavigator', 'No token - resolving to login');
          useAuthStore.getState().setAuthResolved(true);
          clearTimeout(timeoutId);
          return;
        }

        // Phase 1: Instant restore from cache (no network needed)
        logger.info('AppNavigator', 'Checking for cached user');
        const { hydrateUser } = useAuthStore.getState();
        const cachedUser = await hydrateUser();
        logger.info('AppNavigator', `Cache check: ${cachedUser ? 'FOUND' : 'NONE'}`);

        if (!mounted) return; // Component unmounted

        if (cachedUser) {
          // User is already visible — verify in the background silently
          logger.info('AppNavigator', 'Cached user found - resolving immediately');
          useAuthStore.getState().setAuthResolved(true); // CRITICAL: Must resolve BEFORE early return
          clearTimeout(timeoutId);

          authApi.me()
            .then((freshProfile) => {
              if (mounted) {
                logger.info('AppNavigator', 'Background profile refresh succeeded');
                useAuthStore.getState().setUser(freshProfile);
              }
            })
            .catch(async (error) => {
              if (mounted && error?.status === 401) {
                logger.warn('AppNavigator', 'Background refresh failed: 401 - clearing auth');
                await useAuthStore.getState().clearAuth();
              }
            });
          return; // UI is already showing — no need to block
        }

        // Phase 2: No cache (first login) — must wait for network
        logger.info('AppNavigator', 'No cache - fetching profile from network');
        try {
          const profilePromise = authApi.me();
          const timeoutPromise = new Promise((_, reject) =>
            setTimeout(() => reject(new Error('Session check timed out')), 10000)
          );
          const profile = await Promise.race([profilePromise, timeoutPromise]);

          if (mounted) {
            logger.info('AppNavigator', 'Profile fetch succeeded');
            useAuthStore.getState().setUser(profile);
          }
        } catch (error) {
          logger.warn('AppNavigator', `Session hydration failed: ${error?.message}`);
          if (mounted) {
            // Only a real auth failure ends the session. On a network or server error the
            // saved sign-in stays; the offline banner explains and the splash still resolves.
            if (error?.status === 401) {
              await useAuthStore.getState().clearAuth();
            }
          }
        }

        if (mounted) {
          logger.info('AppNavigator', 'Session hydration complete');
          useAuthStore.getState().setAuthResolved(true);
          clearTimeout(timeoutId);
        }
      } catch (err) {
        // Catch any unexpected errors (SecureStore failures, etc.)
        logger.warn('AppNavigator', `Unexpected error in session hydration: ${err?.message}`);
        if (mounted) {
          useAuthStore.getState().setAuthResolved(true);
          clearTimeout(timeoutId);
        }
      }
    };

    hydrateSession();

    // Cleanup function
    return () => {
      mounted = false;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, []); // Empty dependency array - only run once on mount

  const fullyVerified = isUserFullyVerified(user);
  const selfVerified = isUserSelfVerified(user);

  // Shared stack header options
  const stackScreenOptions = {
    headerStyle: {
      backgroundColor: colors.surface,
    },
    headerTitleStyle: {
      color: colors.text,
      fontSize: HEADER_TITLE_SIZE,
      fontWeight: typography.title3.fontWeight,
      letterSpacing: 0,
    },
    headerTintColor: colors.primary,
    headerBackTitle: '',
    headerShadowVisible: true,
    contentStyle: {
      backgroundColor: colors.background,
    },
  };

  return (
    <Stack.Navigator screenOptions={stackScreenOptions}>
      {!isAuthResolved ? (
        <Stack.Screen name="Splash" component={SplashScreen} options={{ headerShown: false, animation: 'none' }} />
      ) : !isAuthenticated ? (
        <>
          <Stack.Screen name={ROUTES.LOGIN} component={LoginScreen} options={{ headerShown: false }} />
          <Stack.Screen name={ROUTES.REGISTER} component={RegisterScreen} options={{ headerShown: false }} />
          <Stack.Screen name={ROUTES.OTP} component={OTPScreen} options={{ headerShown: false }} />
        </>
      ) : fullyVerified ? (
        <>
          <Stack.Screen name={ROUTES.MAIN_TABS} component={MainTabs} options={{ headerShown: false }} />
          <Stack.Screen name={ROUTES.JOB_DETAIL} component={JobDetailScreen} options={{ title: 'Job' }} />
          <Stack.Screen name={ROUTES.CHECKLIST} component={ChecklistScreen} options={{ title: 'Checklist' }} />
          <Stack.Screen name={ROUTES.BUCKET} component={BucketScreen} options={{ headerShown: false }} />
          <Stack.Screen name={ROUTES.REVIEW} component={ReviewScreen} options={{ headerShown: false }} />
          <Stack.Screen name={ROUTES.SUBMIT} component={SubmitScreen} options={{ headerShown: false }} />
          <Stack.Screen name={ROUTES.HISTORY} component={HistoryScreen} options={{ headerShown: false }} />
          <Stack.Screen name={ROUTES.NOT_FOUND} component={NotFoundScreen} options={{ headerShown: false }} />
        </>
      ) : selfVerified && isDocumentUploaded ? (
        <Stack.Screen name="PendingApproval" component={PendingApprovalScreen} options={{ headerShown: false }} />
      ) : (
        <Stack.Screen name={ROUTES.VERIFICATION} component={VerificationScreen} options={{ headerShown: false }} />
      )}
    </Stack.Navigator>
  );
};

const AppNavigatorWithErrorBoundary = () => (
  <ErrorBoundary>
    <AppNavigator />
  </ErrorBoundary>
);

export default AppNavigatorWithErrorBoundary;
