import React, { useEffect, useState } from 'react';
import { Platform, ScrollView, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Feather, Ionicons } from '@expo/vector-icons';

import { createMembersApi, AlarmSoundMode as ApiAlarmSoundMode } from '@/src/api/members';
import {
  AlarmStage,
  ArrivalCheckSoundMode,
  DepartureSoundMode,
  getArrivalCheckSoundMode,
  getDepartureSoundMode,
  requestNotificationPermission,
  sendAlarm,
  sendArrivalAlarm,
  sendArrivalCheckAlarm,
  sendArrivalConfirmAlarm,
  setArrivalCheckSoundMode,
  setDepartureSoundMode,
} from '@/src/utils/notifications';

// 프론트 로컬 모드('sound'|'vibrate'|'silent')와 스프링 AlarmSoundMode('SOUND'|'VIBRATE'|'SILENT') 간 변환
const toApiMode = (m: ArrivalCheckSoundMode): ApiAlarmSoundMode => m.toUpperCase() as ApiAlarmSoundMode;
const fromApiMode = (m: ApiAlarmSoundMode): ArrivalCheckSoundMode => m.toLowerCase() as ArrivalCheckSoundMode;

type ToggleMode = 'sound' | 'vibrate' | 'silent';
const PREVIEW_DESTINATION = '목적지';
const PREVIEW_NICKNAME = 'XX';
const MODE_LABELS: Record<ToggleMode, string> = { sound: '소리', vibrate: '진동', silent: '무음' };

// 소리가 휴대폰의 어느 음량을 따르는지 — 휴대폰 음량 설정 화면의 아이콘과 같은 모양으로 보여준다.
// 2차만 알람 음량(DepartureAlarmSoundService가 USAGE_ALARM으로 재생), 나머지는 알림 채널이라 알림 음량.
type VolumeStream = 'notification' | 'alarm';
const VOLUME_ICONS: Record<VolumeStream, 'notifications-outline' | 'alarm-outline'> = {
  notification: 'notifications-outline',
  alarm: 'alarm-outline',
};

// 모든 알람 카드 공용 — OS 채널 설정 화면 대신 앱 자체 소리/진동/무음 토글로 제어(도착
// 예정/완료는 서버 동기화, 나머지는 로컬 저장이라는 차이만 있고 UI는 동일). 토글 선택
// 자체가 미리듣기 — 고른 모드로 바로 테스트 알림을 하나 띄워서 소리/진동을 즉시 들려줌
// (무음을 고르면 그 무음 상태 그대로가 피드백). 별도 "미리듣기" 버튼 불필요.
function ToggleAlarmCard({
  title,
  desc,
  volume,
  mode,
  loaded,
  onSelect,
}: {
  title: string;
  desc: string;
  volume: VolumeStream;
  mode: ToggleMode;
  loaded: boolean;
  onSelect: (mode: ToggleMode) => void;
}) {
  return (
    <View className="bg-input rounded-2xl p-4">
      <View className="flex-row items-center gap-2">
        <Ionicons name={VOLUME_ICONS[volume]} size={20} className="text-personal" />
        <Text className="flex-1 text-[15px] font-bold text-foreground">{title}</Text>
      </View>
      <Text className="text-[13px] text-mutedForeground leading-[19px] mt-1.5">{desc}</Text>
      {Platform.OS === 'android' && Number(Platform.Version) >= 26 && (
        <View className="flex-row mt-2.5 gap-1 bg-input rounded-[14px] p-1">
          {(Object.keys(MODE_LABELS) as ToggleMode[]).map((m) => (
            <TouchableOpacity
              key={m}
              disabled={!loaded}
              className={`flex-1 items-center rounded-[11px] py-2 ${mode === m ? 'bg-primary' : ''}`}
              onPress={() => onSelect(m)}
            >
              <Text className={`text-[13px] ${mode === m ? 'text-primaryForeground font-bold' : 'text-mutedForeground font-semibold'}`}>
                {MODE_LABELS[m]}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      {Platform.OS === 'android' && Number(Platform.Version) < 26 && (
        <Text className="mt-2.5 text-xs text-mutedForeground">안드로이드 8.0 미만 지원 X</Text>
      )}
    </View>
  );
}

function ArrivalCheckCard() {
  const [mode, setMode] = useState<ArrivalCheckSoundMode>('sound');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getArrivalCheckSoundMode().then((m) => {
      if (!cancelled) {
        setMode(m);
        setLoaded(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSelect = async (next: ArrivalCheckSoundMode) => {
    setMode(next); // 낙관적 업데이트 — 실패해도 다음 발송 때 저장된 값 기준으로 다시 시도되므로 롤백 불필요
    await setArrivalCheckSoundMode(next).catch(() => {});
    const { granted } = await requestNotificationPermission();
    if (!granted) return; // 피드백용이라 별도 안내 없이 조용히 무시
    await sendArrivalCheckAlarm(PREVIEW_DESTINATION).catch(() => {});
  };

  return (
    <ToggleAlarmCard
      title="도착 확인 알림"
      volume="notification"
      desc="목적지 근처에 오면 도착했는지 확인합니다."
      mode={mode}
      loaded={loaded}
      onSelect={handleSelect}
    />
  );
}

const STAGE_TITLES: Record<AlarmStage, string> = {
  1: '경로 갱신 알림(1차)',
  4: '출발 준비 알림(2차)',
};
const STAGE_DESCS: Record<AlarmStage, string> = {
  1: '출발 준비 시각이 정해지거나 바뀌면 바로 알려드립니다.',
  4: '준비를 시작할 시각이 되면 화면 가득 알려드립니다.',
};

function DepartureStageCard({ stage }: { stage: AlarmStage }) {
  const [mode, setMode] = useState<DepartureSoundMode>('sound');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getDepartureSoundMode(stage).then((m) => {
      if (!cancelled) {
        setMode(m);
        setLoaded(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [stage]);

  const handleSelect = async (next: DepartureSoundMode) => {
    setMode(next);
    await setDepartureSoundMode(stage, next).catch(() => {});
    const { granted } = await requestNotificationPermission();
    if (!granted) return;
    // 실제 알림처럼 시각이 들어간 문구를 보여주기 위한 임의 값 — 1차는 준비 시작 시각, 2차는 출발 마감 시각
    const sampleTime = Date.now() + (stage === 4 ? 10 : 30) * 60 * 1000;
    await sendAlarm(
      'personal', stage, PREVIEW_DESTINATION, null,
      stage === 4 ? sampleTime : undefined, undefined, undefined,
      stage === 1 ? sampleTime : undefined,
    ).catch(() => {});
  };

  return (
    <ToggleAlarmCard
      title={STAGE_TITLES[stage]}
      desc={STAGE_DESCS[stage]}
      volume={stage === 4 ? 'alarm' : 'notification'}
      mode={mode}
      loaded={loaded}
      onSelect={handleSelect}
    />
  );
}

// 도착 예정/완료는 FCM이라 발송 시점에 스프링이 선호도를 알고 있어야 함 — 로컬 저장이 아니라
// 서버(MemberSetting)에 저장한다. API가 부분 업데이트를 지원해서(PATCH /api/members/me/arrival-sound,
// 바뀐 필드만 보내면 나머지는 서버에서 유지) 토글 하나 누를 때마다 그 필드만 딱 보내면 됨 —
// 다른 쪽 값을 매번 같이 챙겨 보낼 필요가 없어서 두 토글이 서로 완전히 독립적으로 동작함.
function ArrivalGroupCards() {
  const [expectedMode, setExpectedMode] = useState<ArrivalCheckSoundMode>('sound');
  const [completeMode, setCompleteMode] = useState<ArrivalCheckSoundMode>('sound');
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    createMembersApi()
      .getMyProfile()
      .then((res) => {
        if (cancelled || !res.data) return;
        setExpectedMode(fromApiMode(res.data.arrival_expected_sound_mode));
        setCompleteMode(fromApiMode(res.data.arrival_complete_sound_mode));
      })
      .catch(() => {}) // 조회 실패 시 기본값(소리) 유지 — 아래 finally에서 어차피 토글은 활성화됨
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSelect = async (field: 'expected' | 'complete', next: ArrivalCheckSoundMode) => {
    if (field === 'expected') setExpectedMode(next);
    else setCompleteMode(next);

    // 부분 업데이트라 바뀐 필드만 보냄 — 다른 쪽 현재값을 알 필요 없음
    createMembersApi()
      .updateArrivalSound(
        field === 'expected'
          ? { arrival_expected_sound_mode: toApiMode(next) }
          : { arrival_complete_sound_mode: toApiMode(next) },
      )
      .catch(() => {});

    const { granted } = await requestNotificationPermission();
    if (!granted) return; // 피드백용이라 별도 안내 없이 조용히 무시
    if (field === 'expected') {
      await sendArrivalAlarm(PREVIEW_NICKNAME, '오후 3시 20분', next).catch(() => {});
    } else {
      await sendArrivalConfirmAlarm(PREVIEW_NICKNAME, '오후 3시 20분', next).catch(() => {});
    }
  };

  return (
    <>
      <ToggleAlarmCard
        title="도착 예정 알림"
        volume="notification"
        desc="그룹원이 출발하면 몇 시에 도착할지 알려드립니다."
        mode={expectedMode}
        loaded={loaded}
        onSelect={(m) => handleSelect('expected', m)}
      />
      <ToggleAlarmCard
        title="도착 완료 알림"
        volume="notification"
        desc="그룹원이 목적지에 도착하면 알려드립니다."
        mode={completeMode}
        loaded={loaded}
        onSelect={(m) => handleSelect('complete', m)}
      />
    </>
  );
}

export default function AlarmSoundSettingsScreen() {
  const router = useRouter();

  return (
    <SafeAreaView className="flex-1 bg-card">
      <View className="flex-row items-center justify-between px-5 pt-3 pb-2">
        <TouchableOpacity onPress={() => router.back()} hitSlop={12}>
          <Feather name="chevron-left" size={26} className="text-foreground" />
        </TouchableOpacity>
        <Text className="text-[17px] font-bold text-foreground">알림 소리 설정</Text>
        <View style={{ width: 26 }} />
      </View>

      <ScrollView contentContainerClassName="px-5 pb-6 gap-3" showsVerticalScrollIndicator={false}>
        <Text className="text-[13px] font-bold text-mutedForeground mt-2 mb-0.5">출발</Text>
        <DepartureStageCard stage={1} />
        <DepartureStageCard stage={4} />

        <Text className="text-[13px] font-bold text-mutedForeground mt-2 mb-0.5">도착</Text>
        <ArrivalCheckCard />
        <ArrivalGroupCards />
      </ScrollView>
    </SafeAreaView>
  );
}
