import { colors } from '@/src/config/theme';
import React, { useState } from 'react';
import { Linking, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useLocationPermissionStore } from '@/src/store/locationPermissionStore';

// 위치 권한이 "항상 허용"이 아니면 작은 경고 아이콘을 보여준다(버그23). 화면 전체에 떠서 다른
// 컨트롤을 가리던 이전 방식 대신, 호출부(헤더의 아이콘 행)가 직접 자기 flex row 안에 자연스러운
// 한 칸으로 끼워 넣는다 — 겹침 자체가 구조적으로 불가능해진다. 탭하면 간단한 설명 + 설정 이동
// 선택지를 모달로 보여준다.
export default function LocationPermissionWarningIcon() {
  const status = useLocationPermissionStore((s) => s.status);
  const [expanded, setExpanded] = useState(false);
  if (status == null || status === 'granted') return null;

  return (
    <>
      <TouchableOpacity style={styles.badge} onPress={() => setExpanded(true)} activeOpacity={0.8}>
        <Text style={styles.badgeIcon}>⚠</Text>
      </TouchableOpacity>
      <Modal visible={expanded} transparent animationType="fade" onRequestClose={() => setExpanded(false)}>
        <View style={styles.overlay}>
          <View style={styles.card}>
            <Text style={styles.title}>위치 권한이 "항상 허용"이 아니에요</Text>
            <Text style={styles.desc}>
              앱을 꺼두거나 다른 화면을 보고 있으면 위치 추적이 멈춰서 알람이 정확한 시각에 울리지 않을 수 있어요. 설정에서 "항상 허용"으로 바꿔주세요.
            </Text>
            <View style={styles.buttonRow}>
              <TouchableOpacity style={styles.closeButton} onPress={() => setExpanded(false)}>
                <Text style={styles.closeButtonText}>닫기</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.settingsButton}
                onPress={() => { setExpanded(false); Linking.openSettings(); }}
              >
                <Text style={styles.settingsButtonText}>설정으로 이동</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  badge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: colors.destructive,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeIcon: { color: colors.inverseText, fontSize: 15, fontWeight: '700' },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  card: { backgroundColor: colors.card, borderRadius: 16, padding: 20, width: '100%' },
  title: { fontSize: 16, fontWeight: '700', color: colors.foreground, marginBottom: 8 },
  desc: { fontSize: 13, color: colors.mutedForeground, lineHeight: 19, marginBottom: 18 },
  buttonRow: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12 },
  closeButton: { paddingVertical: 8, paddingHorizontal: 12 },
  closeButtonText: { fontSize: 14, color: colors.mutedForeground, fontWeight: '600' },
  settingsButton: { backgroundColor: colors.primary, borderRadius: 20, paddingVertical: 8, paddingHorizontal: 16 },
  settingsButtonText: { fontSize: 14, color: colors.foreground, fontWeight: '700' },
});
