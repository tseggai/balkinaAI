import React from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import SoftBackdrop from './SoftBackdrop';
import BalkinaLogo from './BalkinaLogo';

interface Category { id: string; name: string }

interface Props {
  visible: boolean;
  categories: Category[];
  loading?: boolean;
  onPick: (category: Category) => void;
  onClose: () => void;
}

/**
 * The categories as a full-screen overlay over the blurred home screen, like the voice overlay:
 * for people who would rather pick than ask. The logo sits where the home screen has it, so the
 * top of the screen keeps its anchor and the list does not float in empty space.
 */
export default function CategoryOverlay({ visible, categories, loading, onPick, onClose }: Props) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.fill}>
        <SoftBackdrop />
        <TouchableOpacity style={[styles.close, { top: insets.top + 6 }]} onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
          <Ionicons name="close" size={22} color="#374151" />
        </TouchableOpacity>
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 32 }]} showsVerticalScrollIndicator={false}>
          <BalkinaLogo size="medium" />
          <Text style={styles.eyebrow}>Browse</Text>
          <Text style={styles.title}>What are you looking for?</Text>
          {loading ? <ActivityIndicator size="small" color="#6B7FC4" style={{ marginTop: 28 }} /> : (
            <View style={styles.grid}>
              {categories.map((c) => (
                <TouchableOpacity key={c.id} style={styles.chip} onPress={() => onPick(c)} activeOpacity={0.7} accessibilityRole="button">
                  <Text style={styles.chipText}>{c.name}</Text>
                </TouchableOpacity>
              ))}
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  close: { position: 'absolute', right: 16, width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.9)', borderWidth: 1, borderColor: '#e5e7eb', zIndex: 2 },
  content: { paddingHorizontal: 24, alignItems: 'center' },
  eyebrow: { marginTop: 30, fontSize: 12, fontWeight: '500', color: '#6b7280', letterSpacing: 1.6, textTransform: 'uppercase' },
  title: { marginTop: 6, fontSize: 22, fontWeight: '700', color: '#111827', textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 26 },
  chip: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#E3E8F6', borderRadius: 24, paddingHorizontal: 18, paddingVertical: 12, shadowColor: '#4F5FA8', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  chipText: { fontSize: 15, fontWeight: '600', color: '#374151' },
});
