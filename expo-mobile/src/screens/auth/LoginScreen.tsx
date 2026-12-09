import * as React from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StatusBar, View } from "react-native";
import * as Haptics from "expo-haptics";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Input, Text } from "@/components/ui";
import { FieldLabel, Notice } from "../../components/common/Primitives";
import { useAuth } from "../../hooks/useAuth";
import { useResponsive } from "../../hooks/useResponsive";
import { useTheme } from "../../hooks/useTheme";
import { spacing } from "../../theme/designSystem";
import { validators } from "../../util/validators";
import { ROUTES } from "../../util/constants";

const LoginScreen = ({ navigation }) => {
  const { login } = useAuth();
  const { maxCardWidth, isTablet } = useResponsive();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const [phoneNumber, setPhoneNumber] = React.useState("");
  const [error, setError] = React.useState("");
  const [loading, setLoading] = React.useState(false);

  const handleSubmit = async () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    const validation = validators.phone(phoneNumber);
    if (!validation.valid) {
      setError(validation.message);
      return;
    }
    setLoading(true);
    setError("");
    const result = await login(phoneNumber);
    setLoading(false);
    if (result.success) navigation.navigate(ROUTES.OTP);
    else setError(result.fieldErrors?.phone_number || result.error);
  };

  return (
    <View className="flex-1 bg-background">
      <StatusBar barStyle="dark-content" translucent backgroundColor="transparent" />
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} className="flex-1">
        <ScrollView contentContainerStyle={{ flexGrow: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} bounces={false}>
          <View
            className="flex-1"
            style={{
              paddingHorizontal: spacing.lg,
              paddingTop: insets.top + spacing.xl,
              paddingBottom: insets.bottom + spacing.xl,
              alignItems: isTablet ? "center" : "stretch",
            }}
          >
            <View style={{ width: "100%", maxWidth: maxCardWidth ?? "100%" }}>
              <View className="mb-6">
                <Text className="text-3xl font-extrabold text-foreground">Enter your phone number</Text>
                <Text className="mt-1 text-base font-medium text-muted-foreground">We will send you a code by SMS.</Text>
              </View>

              <FieldLabel>Mobile number</FieldLabel>
              <View className={`h-16 flex-row items-center rounded-2xl border bg-surface px-4 ${error ? "border-destructive" : "border-border"}`} style={colors.shadowSm}>
                <Text className="mr-3 text-base font-bold text-foreground">+91</Text>
                <View className="h-6 w-px bg-border mr-3" />
                <Input
                  placeholder="10-digit mobile number"
                  keyboardType="number-pad"
                  autoFocus
                  value={phoneNumber}
                  accessibilityLabel="Mobile number"
                  textContentType="telephoneNumber"
                  autoComplete="tel"
                  onChangeText={(text) => { setPhoneNumber(text); setError(""); }}
                  maxLength={10}
                  className="flex-1 border-0 bg-transparent text-xl font-bold text-foreground"
                />
              </View>
              {error ? <Notice tone="danger" title="Code not sent" message={error} icon="alert-circle-outline" className="mt-3" /> : null}

              <Button size="lg" loading={loading} onPress={handleSubmit} accessibilityLabel="Send code" className="mt-6">
                Send code
              </Button>

              <View className="mt-6 flex-row items-center justify-center gap-2">
                <Text className="text-base font-medium text-muted-foreground">New here?</Text>
                <Button variant="ghost" onPress={() => navigation.navigate(ROUTES.REGISTER)}>Create account</Button>
              </View>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
};

export default LoginScreen;
