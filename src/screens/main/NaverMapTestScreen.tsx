import { Feather } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { NaverMapView } from '@mj-studio/react-native-naver-map';
import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

// 네이버맵 SDK 렌더링 최소 확인용(2026-09-23) — 실제 경로선(MultiPathOverlay) 연동 전,
// client_id 인증 + 타일 로딩이 정상 동작하는지만 확인한다.
export default function NaverMapTestScreen() {
  const router = useRouter();
  const [initialized, setInitialized] = useState(false);

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity style={styles.backBtn} onPress={() => router.back()}>
          <Feather name="chevron-left" size={22} color="#1A1A1A" />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>네이버맵 SDK 테스트</Text>
        <View style={{ width: 36 }} />
      </View>

      <View style={styles.statusBar}>
        <Feather name={initialized ? 'check-circle' : 'loader'} size={16} color={initialized ? '#30D158' : '#888888'} />
        <Text style={styles.statusText}>
          {initialized ? '지도 초기화 성공 (onInitialized 발생)' : '초기화 대기 중...'}
        </Text>
      </View>

      <NaverMapView
        style={styles.map}
        initialCamera={{ latitude: 37.497942, longitude: 127.027621, zoom: 15 }}
        onInitialized={() => setInitialized(true)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#FFFFFF' },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 20, paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#E0E0E0',
  },
  backBtn: {
    width: 36, height: 36, borderRadius: 18,
    backgroundColor: '#F0F0F0', alignItems: 'center', justifyContent: 'center',
  },
  headerTitle: { fontSize: 16, fontWeight: '600', color: '#1A1A1A' },
  statusBar: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingHorizontal: 20, paddingVertical: 10,
    backgroundColor: '#F5F5F5',
  },
  statusText: { fontSize: 13, color: '#1A1A1A' },
  map: { flex: 1 },
});
