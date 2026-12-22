import React from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

interface Category { id: string; name: string }

interface Props {
  visible: boolean;
  categories: Category[];
  loading?: boolean;
  onPick: (category: Category) => void;
  onClose: () => void;
}

/** The categories, one tap away from the home screen for people who would rather pick than ask. */
export default function CategorySheet({ visible, categories, loading, onPick, onClose }: Props) {
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        <View style={styles.sheet}>
          <View style={styles.head}>
            <Text style={styles.title}>Browse categories</Text>
            <TouchableOpacity onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
              <Ionicons name="close" size={22} color="#6b7280" />
            </TouchableOpacity>
          </View>
          {loading ? <ActivityIndicator size="small" color="#6B7FC4" style={{ marginVertical: 24 }} /> : (
            <ScrollView contentContainerStyle={styles.grid} showsVerticalScrollIndicator={false}>
              {categories.map((c) => (
                <TouchableOpacity key={c.id} style={styles.chip} onPress={() => onPick(c)} activeOpacity={0.7} accessibilityRole="button">
                  <Text style={styles.chipText}>{c.name}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(17,24,39,0.45)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 34, maxHeight: '70%' },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 },
  title: { fontSize: 18, fontWeight: '700', color: '#111827' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingBottom: 6 },
  chip: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e5e7eb', borderRadius: 24, paddingHorizontal: 18, paddingVertical: 11 },
  chipText: { fontSize: 15, fontWeight: '600', color: '#374151' },
});
