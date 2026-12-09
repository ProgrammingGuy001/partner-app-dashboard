import { useState } from 'react';
import { Alert, Linking } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { validators } from '../util/validators';
import { compressPickedImage } from '../util/image';
import { useToast } from './useToast';

export const useFileUpload = ({ pickerTypes, allowedTypes, allowedExtensions } = {}) => {
  const [file, setFile] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);
  const toast = useToast();

  // Compress first, then validate: a 9MB camera photo shrinks to a few hundred KB
  // and passes, where validating the original would have rejected it outright.
  const applySelectedFile = async (picked) => {
    const selectedFile = await compressPickedImage(picked);
    const validation = validators.file(selectedFile, { allowedTypes, allowedExtensions });
    if (!validation.valid) {
      setError(validation.message);
      toast.error(validation.message);
      return;
    }
    setFile(selectedFile);
  };

  const handleFileSelect = async () => {
    setError(null);

    const result = await DocumentPicker.getDocumentAsync({
      type: pickerTypes || ['image/jpeg', 'image/jpg', 'image/png', 'application/pdf'],
      copyToCacheDirectory: true,
      multiple: false,
    });

    if (result.canceled) return;

    await applySelectedFile(result.assets?.[0]);
  };

  /** Camera path for image evidence. Documents (PDF/DOC) still go through handleFileSelect. */
  const handleCameraCapture = async () => {
    setError(null);

    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert(
        'Camera permission needed',
        'Camera access is needed to take a photo. Enable it in Settings to continue.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open settings', onPress: () => Linking.openSettings() },
        ],
      );
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      quality: 0.7,
      exif: false,
    });
    if (result.canceled) return;

    const asset = result.assets?.[0];
    if (!asset) return;

    await applySelectedFile({
      uri: asset.uri,
      name: asset.fileName || `photo-${Date.now()}.jpg`,
      mimeType: asset.mimeType || 'image/jpeg',
      size: asset.fileSize,
    });
  };

  const clearFile = () => {
    setFile(null);
    setError(null);
  };

  const reset = () => {
    setFile(null);
    setUploading(false);
    setError(null);
  };

  return {
    file,
    uploading,
    error,
    setUploading,
    handleFileSelect,
    handleCameraCapture,
    clearFile,
    reset,
  };
};
