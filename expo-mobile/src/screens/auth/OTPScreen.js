import React, { useEffect, useState } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StatusBar, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Text } from "@/components/ui";
import { useAuth } from "../../hooks/useAuth";
import { useAuthStore } from "../../store/authStore";
import { useResponsive } from "../../hooks/useResponsive";
import { useTheme } from "../../hooks/useTheme";
import { validators } from "../../util/validators";
import { FieldLabel, Notice } from '../../components/common/Primitives';
import { radii, spacing, typography } from '../../theme/designSystem';

const OTP_LENGTH = 6;
const RESEND_SECONDS = 60;

// One box for the whole code: SMS autofill fills it in a single step.
const OTPScreen = ({ navigation }) => {
  const { verifyOtp, resendOtp } = useAuth();
  const phoneNumber = useAuthStore((state) => state.phoneNumber);
  const { maxCardWidth, isTablet } = useResponsive();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();

  const [otp, setOtp] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [resendLoading, setResendLoading] = useState(false);
  const [timer, setTimer] = useState(RESEND_SECONDS);

  useEffect(() => {
    if (!phoneNumber) navigation.navigate("Login");
  }, [phoneNumber, navigation]);

  useEffect(() => {
    if (timer <= 0) return;
    const interval = setInterval(() => setTimer((p) => p - 1), 1000);
    return () => clearInterval(interval);
  }, [timer]);

  const handleChange = (value) => {
    setOtp(value.replace(/\D/g, "").slice(0, OTP_LENGTH));
    setError("");
  };

  const handleSubmit = async () => {
    const validation = validators.otp(otp);
    if (!validation.valid) {
      setError(validation.message);
      return;
    }
    setLoading(true);
    const result = await verifyOtp(otp);
    setLoading(false);
    if (!result.success) {
      setError(result.error);
      setOtp("");
    }
  };

  const handleResend = async () => {
    setResendLoading(true);
    const result = await resendOtp();
    setResendLoading(false);
    if (!result.success) {
      setError(result.error);
      return;
    }
    setTimer(RESEND_SECONDS);
    setOtp("");
    setError("");
  };

  const otpComplete = otp.length === OTP_LENGTH;

  return (
    <View className="flex-1 bg-background">
      <StatusBar barStyle="dark-content" translucent backgroundColor="transparent" />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: spacing.lg,
            paddingTop: insets.top + spacing.xl,
            paddingBottom: insets.bottom + spacing.lg,
            alignItems: isTablet ? "center" : "stretch",
          }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          <View style={{ width: "100%", maxWidth: maxCardWidth ?? "100%" }}>
            <Text style={typography.title1} className="text-foreground">Enter the 6-digit code</Text>
            <Text style={typography.callout} className="mb-6 mt-1 text-muted-foreground">
              We sent it by SMS to {phoneNumber || "your phone"}
            </Text>

            <FieldLabel>Code</FieldLabel>
            <TextInput
              value={otp}
              onChangeText={handleChange}
              maxLength={OTP_LENGTH}
              keyboardType="number-pad"
              textContentType="oneTimeCode"
              autoComplete="sms-otp"
              autoFocus
              placeholder="______"
              placeholderTextColor={colors.textMuted}
              accessibilityLabel="6-digit code"
              editable={!loading}
              style={{
                minHeight: spacing.xl * 2,
                borderWidth: 2,
                borderColor: error ? colors.danger : colors.primary,
                borderRadius: radii.lg,
                backgroundColor: colors.surface,
                textAlign: "center",
                letterSpacing: spacing.sm,
                ...typography.title1,
                color: colors.text,
              }}
            />

            {error ? <Notice tone="danger" message={error} className="mt-3" /> : null}

            <Button
              onPress={handleSubmit}
              disabled={!otpComplete || loading}
              loading={loading}
              accessibilityLabel="Sign in"
              accessibilityState={{ disabled: !otpComplete || loading, busy: loading }}
              size="lg"
              className="mt-6"
            >
              Sign in
            </Button>

            <View className="mt-4 items-center">
              {timer > 0 ? (
                <Text style={typography.callout} className="text-muted-foreground">
                  Get a new code in {timer}s
                </Text>
              ) : (
                <Button variant="ghost" onPress={handleResend} loading={resendLoading} accessibilityLabel="Send code again">
                  Send code again
                </Button>
              )}
              <Button variant="ghost" onPress={() => navigation.navigate("Login")} accessibilityLabel="Change phone number">
                Change phone number
              </Button>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
};

export default OTPScreen;
