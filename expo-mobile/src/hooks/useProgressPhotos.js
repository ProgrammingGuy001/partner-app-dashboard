import { useState } from 'react';
import { Alert, Linking } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useToast } from './useToast';
import { compressPickedImage, fileSizeBytes } from '../util/image';
import { MAX_PROGRESS_PHOTOS, MAX_PROGRESS_PHOTO_BYTES } from '../util/dailyReport';

/** Progress photo picking, camera capture, compression and capping for the daily report. */
export const useProgressPhotos = () => {
  const toast = useToast();
  const [photos, setPhotos] = useState([]);

  const addAssets = async (assets) => {
    const files = await Promise.all(assets.map((asset) => compressPickedImage({
      uri: asset.uri,
      name: asset.fileName || `progress-${Date.now()}.jpg`,
      mimeType: asset.mimeType || 'image/jpeg',
      size: asset.fileSize,
    })));
    const compressed = files.filter(Boolean);
    const valid = compressed.filter((file) => (file.size ?? fileSizeBytes(file.uri) ?? 0) <= MAX_PROGRESS_PHOTO_BYTES);
    setPhotos((current) => [...current, ...valid].slice(0, MAX_PROGRESS_PHOTOS));
    if (valid.length < compressed.length) {
      toast.error('Each progress photo must be 2 MB or smaller after compression');
    }
  };

  const pickFromLibrary = async () => {
    const available = MAX_PROGRESS_PHOTOS - photos.length;
    if (available <= 0) return;
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert(
        'Photo access needed',
        'Photo access is needed to add progress photos. Enable it in Settings to continue.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open settings', onPress: () => Linking.openSettings() },
        ],
      );
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: available,
      quality: 0.7,
    });
    if (result.canceled) return;
    await addAssets(result.assets);
  };

  const takePhoto = async () => {
    if (photos.length >= MAX_PROGRESS_PHOTOS) return;
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert(
        'Camera permission needed',
        'Camera access is needed to take progress photos. Enable it in Settings to continue.',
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
    await addAssets(result.assets);
  };

  /** Single entry point for the UI: offer both the camera and the library. */
  const pick = () => {
    if (photos.length >= MAX_PROGRESS_PHOTOS) return;
    Alert.alert('Add progress photo', undefined, [
      { text: 'Take photo', onPress: takePhoto },
      { text: 'Choose from library', onPress: pickFromLibrary },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const remove = (index) => setPhotos((current) => current.filter((_, i) => i !== index));
  const reset = () => setPhotos([]);

  return { photos, pick, takePhoto, pickFromLibrary, remove, reset };
};
