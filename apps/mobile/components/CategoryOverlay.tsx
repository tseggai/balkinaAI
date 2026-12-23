import React, { useState } from 'react';
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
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

/** Between two chips in a row. */
const COLUMN_GAP = 10;
/** Between two rows of chips: packed when the screen is full, up to the larger one when there is room. */
const ROW_GAP = 10;
const MAX_ROW_GAP = 28;
/** Above and below a chip's label: the same two ends. */
const CHIP_PAD = 12;
const MAX_CHIP_PAD = 15;
/** The least distance between the heading and the first row of chips. */
const AREA_TOP = 30;

/**
 * How far the chip cloud may open up. `room` is the height it may fill, `packed` its height with
 * the tightest spacing and `chip` the height of one chip in that state. Spare height goes to the
 * gaps between rows first, then into slightly taller chips; what is still left centres the cloud.
 * With no spare height the cloud stays packed and the screen scrolls.
 */
function spread(room: number, packed: number, chip: number): { rowGap: number; pad: number } {
  const spare = room - packed;
  if (packed <= 0 || chip <= 0 || spare <= 0) return { rowGap: ROW_GAP, pad: CHIP_PAD };
  const rows = Math.max(1, Math.round((packed + ROW_GAP) / (chip + ROW_GAP)));
  const rowGap = rows > 1 ? Math.min(MAX_ROW_GAP, ROW_GAP + Math.floor(spare / (rows - 1))) : ROW_GAP;
  const left = spare - (rows - 1) * (rowGap - ROW_GAP);
  const pad = Math.min(MAX_CHIP_PAD, CHIP_PAD + Math.floor(left / (rows * 2)));
  return { rowGap, pad };
}

/**
 * The categories as a full-screen overlay over the blurred home screen, like the voice overlay:
 * for people who would rather pick than ask. The logo sits where the home screen has it, so the
 * top of the screen keeps its anchor; the heading stands clear of it and the chips open up over
 * the height that is left, so the list is not pressed against the top with half the screen empty.
 */
export default function CategoryOverlay({ visible, categories, loading, onPick, onClose }: Props) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  // Three measures of the layout: the space under the heading, and the chip cloud and one chip at
  // their tightest. The last two come from an unseen copy of the cloud that never changes its
  // spacing, so the spacing chosen from them cannot feed back into them.
  const [areaH, setAreaH] = useState(0);
  const [packedH, setPackedH] = useState(0);
  const [chipH, setChipH] = useState(0);

  // Clear of the logo: more on a tall phone, less on a short one.
  const underLogo = Math.min(60, Math.max(38, Math.round(height * 0.066)));
  const measured = areaH > 0 && packedH > 0 && chipH > 0;
  const { rowGap, pad } = spread(areaH - AREA_TOP, packedH, chipH);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.fill}>
        <SoftBackdrop />
        <TouchableOpacity style={[styles.close, { top: insets.top + 6 }]} onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel="Close">
          <Ionicons name="close" size={22} color="#374151" />
        </TouchableOpacity>
        <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 32 }]} showsVerticalScrollIndicator={false}>
          <BalkinaLogo size="medium" />
          <Text style={[styles.eyebrow, { marginTop: underLogo }]}>Browse</Text>
          <Text style={styles.title}>What are you looking for?</Text>
          {loading ? <ActivityIndicator size="small" color="#6B7FC4" style={{ marginTop: 28 }} /> : (
            // Takes the height that is left on the screen, or its own when the chips need more.
            <View style={styles.area} onLayout={(e) => setAreaH(e.nativeEvent.layout.height)}>
              <View
                style={[styles.grid, styles.ruler]}
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                onLayout={(e) => setPackedH(e.nativeEvent.layout.height)}
              >
                {categories.map((c, i) => (
                  <View key={c.id} style={styles.chip} onLayout={i === 0 ? (e) => setChipH(e.nativeEvent.layout.height) : undefined}>
                    <Text style={styles.chipText}>{c.name}</Text>
                  </View>
                ))}
              </View>
              {/* Unseen until measured, so the chips appear in place instead of moving there. */}
              <View style={[styles.grid, { rowGap, opacity: measured ? 1 : 0 }]}>
                {categories.map((c) => (
                  <TouchableOpacity key={c.id} style={[styles.chip, { paddingVertical: pad }]} onPress={() => onPick(c)} activeOpacity={0.7} accessibilityRole="button">
                    <Text style={styles.chipText}>{c.name}</Text>
                  </TouchableOpacity>
                ))}
              </View>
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
  // At least as tall as the screen, so the chip area below the heading can take the free height.
  content: { flexGrow: 1, paddingHorizontal: 24, alignItems: 'center' },
  eyebrow: { fontSize: 12, fontWeight: '500', color: '#6b7280', letterSpacing: 1.6, textTransform: 'uppercase' },
  title: { marginTop: 6, fontSize: 22, fontWeight: '700', color: '#111827', textAlign: 'center' },
  area: { flexGrow: 1, alignSelf: 'stretch', justifyContent: 'center', paddingTop: AREA_TOP },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', columnGap: COLUMN_GAP, rowGap: ROW_GAP },
  ruler: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0 },
  chip: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#E3E8F6', borderRadius: 24, paddingHorizontal: 18, paddingVertical: CHIP_PAD, shadowColor: '#4F5FA8', shadowOpacity: 0.06, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 1 },
  chipText: { fontSize: 15, fontWeight: '600', color: '#374151' },
});
