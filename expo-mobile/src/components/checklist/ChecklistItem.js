import React, { useEffect, useRef, useState } from "react";
import { Linking, View } from "react-native";
import * as Haptics from "expo-haptics";
import Ionicons from "@react-native-vector-icons/ionicons";
import { Button, Input, Text } from "@/components/ui";
import useChecklistStore from "../../store/checklistStore";
import { useFileUpload } from "../../hooks/useFileUpload";
import { useTheme } from "../../hooks/useTheme";
import { getApiErrorMessage } from "../../api/apiErrors";
import { Card, Notice, StatusBadge } from "../common/Primitives";

const STATUS = {
  approved: { label: "Approved", tone: "success" },
  rejected: { label: "Needs fixing", tone: "danger" },
  checked: { label: "Sent for checking", tone: "warning" },
  pending: { label: "Not done", tone: "neutral" },
};

const statusKey = (item) => {
  if (item.review_status === "approved") return "approved";
  if (item.review_status === "rejected") return "rejected";
  return item.checked ? "checked" : "pending";
};

// Every action saves straight away. If a save fails the typed note stays on
// screen and "Try again" repeats the same save.
const ChecklistItem = ({ item }) => {
  const { colors } = useTheme();
  const [note, setNote] = useState(item.comment || "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const retry = useRef(null);
  const saveItem = useChecklistStore((state) => state.saveItem);
  const uploadDocument = useChecklistStore((state) => state.uploadDocument);
  const { handleCameraCapture, file, clearFile } = useFileUpload();

  useEffect(() => {
    // Do not wipe what the installer typed while a save is waiting for a retry.
    if (!retry.current) setNote(item.comment || "");
  }, [item.comment]);

  const run = async (action) => {
    retry.current = action;
    setProblem("");
    setBusy(true);
    try {
      await action();
      retry.current = null;
    } catch (error) {
      setProblem(getApiErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const save = (changes) => run(() => saveItem(item.id, changes));

  // Photo is sent as soon as the camera returns it.
  useEffect(() => {
    if (!file) return;
    run(async () => {
      await uploadDocument(item.id, file);
      clearFile();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file]);

  const takePhoto = async () => {
    setProblem("");
    try {
      await handleCameraCapture();
    } catch (error) {
      setProblem(getApiErrorMessage(error));
    }
  };

  const hasPhoto = Boolean(item.document_link);
  const hasNote = Boolean(note.trim());
  const canMarkDone = hasPhoto && hasNote;

  const markDone = () => {
    if (!canMarkDone) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    save({ checked: true, comment: note.trim() });
  };

  const saveNote = () => {
    if (note !== (item.comment || "")) save({ comment: note });
  };

  const status = STATUS[statusKey(item)];

  return (
    <Card className="mt-4 gap-4">
      <View className="flex-row items-start justify-between gap-3">
        <Text className={`flex-1 text-lg font-semibold ${item.checked ? "text-muted-foreground" : "text-foreground"}`}>
          {item.text}
        </Text>
        <StatusBadge label={status.label} tone={status.tone} />
      </View>

      {item.admin_comment ? (
        <Notice tone="danger" title="Supervisor says" message={item.admin_comment} />
      ) : null}

      <View className="flex-row flex-wrap items-center gap-3">
        <Button variant="outline" size="lg" onPress={takePhoto} disabled={busy}>
          <Ionicons name="camera-outline" size={20} color={colors.primary} />
          <Text>{busy && file ? "Sending photo…" : item.document_link ? "Take new photo" : "Take photo"}</Text>
        </Button>
        {item.document_link ? (
          <Button variant="ghost" size="lg" onPress={() => Linking.openURL(item.document_link)} accessibilityRole="link">
            <Text className="text-primary">See photo</Text>
          </Button>
        ) : null}
      </View>

      <Input
        value={note}
        onChangeText={setNote}
        onBlur={saveNote}
        multiline
        textAlignVertical="top"
        placeholder="Write a short note"
        accessibilityLabel={`Note for ${item.text}`}
        className="min-h-20"
      />

      {problem ? (
        <View className="gap-2">
          <Notice tone="danger" title="Not saved" message={problem} />
          {retry.current ? (
            <Button variant="outline" size="lg" onPress={() => run(retry.current)} disabled={busy}>
              <Text>Try again</Text>
            </Button>
          ) : null}
        </View>
      ) : null}

      {item.review_status === "approved" || item.checked ? null : (
        <View className="gap-1">
          <Text className="text-base font-semibold text-foreground">Needs: a photo and a short note</Text>
          {[["A photo", hasPhoto], ["A short note", hasNote]].map(([label, ok]) => (
            <View key={label} className="flex-row items-center gap-2" accessible accessibilityLabel={`${label}: ${ok ? "added" : "not added yet"}`}>
              <Ionicons name={ok ? "checkmark-circle" : "ellipse-outline"} size={20} color={ok ? colors.success : colors.textMuted} />
              <Text className={`text-base ${ok ? "text-success" : "text-muted-foreground"}`}>{label}</Text>
            </View>
          ))}
        </View>
      )}

      {item.review_status === "approved" ? null : item.checked ? (
        <Button variant="outline" size="lg" onPress={() => save({ checked: false })} disabled={busy}>
          <Text>Undo</Text>
        </Button>
      ) : (
        <Button size="lg" onPress={markDone} loading={busy} disabled={busy || !canMarkDone}>
          <Ionicons name="checkmark-circle-outline" size={20} color={colors.primaryForeground} />
          <Text>{busy ? "Saving…" : "Mark done"}</Text>
        </Button>
      )}
    </Card>
  );
};

export default React.memo(ChecklistItem);
