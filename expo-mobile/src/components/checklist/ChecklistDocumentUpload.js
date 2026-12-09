import React, { useState } from "react";
import { Linking, View } from "react-native";
import Ionicons from "@react-native-vector-icons/ionicons";
import { Button, Text } from "@/components/ui";
import useChecklistStore from "../../store/checklistStore";
import { useFileUpload } from "../../hooks/useFileUpload";
import { useTheme } from "../../hooks/useTheme";
import { Card, Notice } from "../common/Primitives";
import { getApiErrorMessage } from "../../api/apiErrors";

// "Other options": PDF download and uploading a checklist filled on paper.
const ChecklistDocumentUpload = ({ checklistId, jobId, onExport, exporting, exportError }) => {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [problem, setProblem] = useState("");
  const documentLink = useChecklistStore((state) => state.checklist?.document_link);
  const uploadChecklistDocument = useChecklistStore((state) => state.uploadChecklistDocument);
  const { handleFileSelect, file, clearFile } = useFileUpload();

  const upload = async () => {
    setProblem("");
    setIsUploading(true);
    try {
      await uploadChecklistDocument(jobId, checklistId, file);
      clearFile();
    } catch (error) {
      setProblem(getApiErrorMessage(error));
    } finally {
      setIsUploading(false);
    }
  };

  return (
    <Card className="mt-4 gap-4">
      <Button
        variant="ghost"
        size="lg"
        onPress={() => setOpen((value) => !value)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        className="justify-between"
      >
        <Text>Other options</Text>
        <Ionicons name={open ? "chevron-up" : "chevron-down"} size={20} color={colors.textMuted} />
      </Button>

      {open ? (
        <View className="gap-4">
          <Button variant="outline" size="lg" onPress={onExport} loading={exporting} accessibilityLabel="Download checklist as PDF">
            <Text>Download PDF</Text>
          </Button>
          {exportError ? <Notice tone="danger" title="PDF not downloaded" message={exportError} /> : null}

          <Text className="text-base text-muted-foreground">Filled this checklist on paper? Upload it here instead.</Text>
          {documentLink ? (
            <Button variant="ghost" size="lg" onPress={() => Linking.openURL(documentLink)} accessibilityRole="link">
              <Text className="text-primary">See uploaded checklist</Text>
            </Button>
          ) : null}
          {file ? <Text className="text-base font-semibold text-foreground" numberOfLines={1}>{file.name || "Selected file"}</Text> : null}
          {file ? (
            <Button size="lg" onPress={upload} loading={isUploading} disabled={isUploading}>
              <Text>{isUploading ? "Uploading…" : problem ? "Try again" : documentLink ? "Replace file" : "Upload file"}</Text>
            </Button>
          ) : null}
          <Button variant="outline" size="lg" onPress={handleFileSelect} disabled={isUploading}>
            <Ionicons name="document-attach-outline" size={20} color={colors.primary} />
            <Text>{file ? "Choose a different file" : "Choose file"}</Text>
          </Button>
          {problem ? <Notice tone="danger" title="File not uploaded" message={problem} /> : null}
        </View>
      ) : null}
    </Card>
  );
};

export default React.memo(ChecklistDocumentUpload);
