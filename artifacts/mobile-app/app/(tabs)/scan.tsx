import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as ImagePicker from "expo-image-picker";
import { Image } from "expo-image";
import { router } from "expo-router";

import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { useExtractTextFromImage } from "@workspace/api-client-react";

export default function ScanScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const extractText = useExtractTextFromImage();
  const ocrInFlight = useRef(false);

  const [selectedImage, setSelectedImage] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickImage = async (useCamera: boolean) => {
    setError(null);
    try {
      let result: ImagePicker.ImagePickerResult;

      if (useCamera) {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          setError("Brak uprawnień do kamery.");
          return;
        }
        result = await ImagePicker.launchCameraAsync({
          mediaTypes: ["images"],
          quality: 0.85,
          allowsEditing: true,
        });
      } else {
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          setError("Brak uprawnień do galerii.");
          return;
        }
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ["images"],
          quality: 0.85,
          allowsEditing: true,
        });
      }

      if (!result.canceled && result.assets[0]) {
        setSelectedImage(result.assets[0]);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
      }
    } catch {
      setError("Nie udało się wybrać zdjęcia.");
    }
  };

  const handleOcr = async () => {
    if (!selectedImage || ocrInFlight.current) return;
    ocrInFlight.current = true;
    setLoading(true);
    setError(null);

    try {
      // Native FormData accepts a local URI; browsers require an actual Blob.
      const filePayload = {
        uri: selectedImage.uri,
        type: selectedImage.mimeType ?? "image/jpeg",
        name: "scan.jpg",
      };
      let image: Blob;
      if (Platform.OS === "web") {
        const localImage = await fetch(selectedImage.uri);
        if (!localImage.ok) throw new Error("Nie udało się odczytać zdjęcia.");
        image = await localImage.blob();
      } else {
        image = filePayload as unknown as Blob;
      }
      const ocr = await extractText.mutateAsync({ data: { image } });

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.push({
        pathname: "/verify",
        params: {
          imageUri: selectedImage.uri,
          ocrTitle: ocr.title,
          ocrContent: ocr.content,
          ocrSuggestedTags: JSON.stringify(ocr.suggestedTags),
          attachmentId: ocr.attachmentId,
        },
      });
    } catch (err) {
      setError((err as Error).message ?? "Błąd OCR. Spróbuj ponownie.");
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      ocrInFlight.current = false;
      setLoading(false);
    }
  };

  return (
    <View
      style={[
        styles.container,
        { backgroundColor: colors.background, paddingBottom: insets.bottom + 16 },
      ]}
    >
      {!selectedImage ? (
        <View style={styles.pickArea}>
          <View style={[styles.iconCircle, { backgroundColor: colors.accent }]}>
            <Feather name="camera" size={40} color={colors.primary} />
          </View>
          <Text style={[styles.pickTitle, { color: colors.text }]}>Zeskanuj dokument</Text>
          <Text style={[styles.pickSub, { color: colors.mutedForeground }]}>
            Zrób zdjęcie lub wybierz ze galerii, aby wyodrębnić tekst.
          </Text>

          <View style={styles.pickButtons}>
            {Platform.OS !== "web" && (
              <TouchableOpacity
                style={[styles.pickBtn, { backgroundColor: colors.primary }]}
                onPress={() => pickImage(true)}
                activeOpacity={0.85}
              >
                <Feather name="camera" size={20} color="#fff" />
                <Text style={styles.pickBtnText}>Zrób zdjęcie</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[
                styles.pickBtn,
                { backgroundColor: colors.secondary, borderWidth: 1, borderColor: colors.border },
              ]}
              onPress={() => pickImage(false)}
              activeOpacity={0.85}
            >
              <Feather name="image" size={20} color={colors.text} />
              <Text style={[styles.pickBtnText, { color: colors.text }]}>Wybierz z galerii</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : (
        <View style={styles.previewArea}>
          <Image
            source={{ uri: selectedImage.uri }}
            style={styles.previewImage}
            contentFit="contain"
          />
          <View style={styles.previewActions}>
            <TouchableOpacity
              style={[styles.actionBtn, { backgroundColor: colors.muted, borderColor: colors.border }]}
              onPress={() => setSelectedImage(null)}
              disabled={loading}
              accessibilityLabel="Zmień zdjęcie"
              testID="scan-change-image"
              activeOpacity={0.8}
            >
              <Feather name="x" size={18} color={colors.mutedForeground} />
              <Text style={[styles.actionBtnText, { color: colors.mutedForeground }]}>Zmień</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.actionBtn, styles.ocrBtn, { backgroundColor: colors.primary }, loading && styles.disabled]}
              onPress={handleOcr}
              disabled={loading}
              accessibilityLabel="Analizuj zdjęcie"
              testID="scan-analyze"
              activeOpacity={0.85}
            >
              {loading ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <>
                  <Feather name="zap" size={18} color="#fff" />
                  <Text style={styles.ocrBtnText}>Analizuj</Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      )}

      {error && (
        <View style={[styles.errorBox, { backgroundColor: colors.destructive + "15" }]}>
          <Feather name="alert-circle" size={14} color={colors.destructive} />
          <Text style={[styles.errorText, { color: colors.destructive }]}>{error}</Text>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    padding: 20,
    gap: 16,
  },
  pickArea: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
  },
  iconCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  pickTitle: {
    fontSize: 22,
    fontWeight: "700",
  },
  pickSub: {
    fontSize: 14,
    textAlign: "center",
    lineHeight: 20,
    maxWidth: 280,
  },
  pickButtons: {
    width: "100%",
    gap: 12,
    marginTop: 8,
  },
  pickBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 15,
    borderRadius: 12,
  },
  pickBtnText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "600",
  },
  previewArea: {
    flex: 1,
    gap: 16,
  },
  previewImage: {
    flex: 1,
    borderRadius: 12,
    backgroundColor: "#000",
  },
  previewActions: {
    flexDirection: "row",
    gap: 12,
  },
  actionBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1,
  },
  actionBtnText: {
    fontSize: 14,
    fontWeight: "500",
  },
  ocrBtn: {
    flex: 2,
    borderWidth: 0,
  },
  ocrBtnText: {
    color: "#fff",
    fontSize: 15,
    fontWeight: "600",
  },
  disabled: {
    opacity: 0.7,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 12,
    borderRadius: 8,
  },
  errorText: {
    fontSize: 13,
    flex: 1,
  },
});
