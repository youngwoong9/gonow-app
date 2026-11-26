import { useThemeColors } from '@/src/hooks/useThemeColors';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import { dedupeCurrentAgainstPlaces } from '@/src/utils/addressSearchHelpers';
import MiniCalendar from '@/src/components/common/MiniCalendar';
import { SegmentedToggle } from '@/src/components/common/SegmentedToggle';
import { WheelPicker } from '@/src/components/common/WheelPicker';
import { createAppointmentsApi } from '@/src/api/appointments';
import { defaultBaseUrl, getErrorMessage } from '@/src/api/client';
import { alarmService } from '@/src/services/alarmService';
import { checkCoreAlarmPermissions } from '@/src/utils/permissions';
import { getAlarmTypeMeta } from '@/src/utils/alarmTypeMeta';
import { toTransportMode } from '@/src/utils/kakaoMapDeeplink';
import { targetTimeToAmpmHourMinute } from '@/src/api/journeys';
import { createMembersApi } from '@/src/api/members';
import { usePlaces } from '@/src/hooks/usePlaces';
import { useCalendarStore } from '@/src/store/calendarStore';
import { useAppointmentStatusStore } from '@/src/store/appointmentStatusStore';
import { useAppointmentDeletionGuard } from '@/src/hooks/useAppointmentDeletionGuard';
import { Entypo, Feather, FontAwesome5, MaterialCommunityIcons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, ScrollView, Share, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const DAY_LABEL = ['일', '월', '화', '수', '목', '금', '토'];
function formatDateLabel(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00');
  return `${d.getFullYear()}년 ${String(d.getMonth() + 1).padStart(2, '0')}월 ${String(d.getDate()).padStart(2, '0')}일 ${DAY_LABEL[d.getDay()]}요일`;
}

const AMPM = ['오전', '오후'];
const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 1));
// 5분 단위(캐시 적중률 — subway_schedule.py의 MODE_DEADLINE 캐시 키가 분 단위까지 포함함)
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'));

type MemberTransport = 'public' | 'car';
interface Member { id: string; name: string; isMe: boolean; isHost?: boolean; transport?: MemberTransport; }
type Transport = 'public' | 'car';

interface GroupAlarm {
  id: string;
  appointmentId?: number;
  ampm: string; hour: string; minute: string;
  place: string; place_address?: string; place_lat?: number; place_lng?: number;
  members: Member[]; inviteCode: string;
  transport: Transport;
  isCurrentUserHost?: boolean;
  date?: string;
}

const appointmentsApi = createAppointmentsApi();
const membersApi = createMembersApi();

function toTargetTime(date: string, ampm: string, hour: string, minute: string): string {
  let h = parseInt(hour, 10);
  if (ampm === '오후' && h !== 12) h += 12;
  if (ampm === '오전' && h === 12) h = 0;
  return `${date}T${String(h).padStart(2, '0')}:${minute}:00`;
}

const DEFAULT_ALARM: GroupAlarm = {
  id: '', ampm: '오전', hour: '7', minute: '00',
  place: '', place_address: '', place_lat: undefined, place_lng: undefined,
  members: [{ id: 'me', name: '가가가(본인)', isMe: true }], inviteCode: '',
  transport: 'public' as Transport,
  date: '',
};

type ViewType = 'edit' | 'place' | 'date';

// BottomSheet가 아니라 일반 화면이다 — PersonalAlarmEditScreen.tsx 상단 주석 참고(WheelPicker가
// BottomSheetScrollView 안에서 스와이프를 못 받던 문제의 근본 해결). GroupAllAlarmSheet.tsx의
// 'list'/'join'/'candidates' 뷰는 그대로 바텀시트로 남고, 여기(이전의 'edit'/'place'/'date'
// 뷰)만 분리됐다 — 저장/삭제/탈퇴/추방 성공 시 bumpAlarmVersion()만 호출하면 list 시트가 자기
// alarmVersion 구독으로 알아서 새로고침된다(같은 컴포넌트가 아니게 됐으므로 여기서 직접
// loadAlarms()를 부르지 않는다).
export default function GroupAllAlarmEditScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ appointmentId?: string }>();
  const editAppointmentId = params.appointmentId ? Number(params.appointmentId) : undefined;
  const colors = useThemeColors();
  const alarmTypeMeta = getAlarmTypeMeta(colors);
  const { selectedDate, bumpAlarmVersion } = useCalendarStore();
  const { participantsVersion } = useAppointmentStatusStore();
  const { places, searchKey, loadPlaces, savePlace, deletePlace } = usePlaces();

  const [view, setView] = useState<ViewType>('edit');
  const [editAlarm, setEditAlarm] = useState<GroupAlarm>(DEFAULT_ALARM);
  // 목표시각/목적지/이동수단은 목록 화면이 이미 정확한 값을 갖고 있어 openEdit()이 즉시
  // 채워도 되지만, 멤버 목록(실제 이름/방장 여부)과 초대코드는 목록 API에 없어서
  // getAppointment() 상세 조회가 끝나야 정확해진다 — 그 전엔 placeholder(DEFAULT_ALARM의
  // "가가가(본인)" 등)가 잠깐 보이는 깜빡임이 실기기에서 발견됐다(2026-09-11). 이 값이
  // 매번 새로 달라질 수 있는 "그 그룹만의 실시간 정보"라 회원 설정처럼 미리 캐싱해두는
  // 방식은 안 맞고, 대신 로딩 중엔 그 두 섹션만 로딩 표시로 대체한다(아래 렌더 참고).
  const [memberDetailLoading, setMemberDetailLoading] = useState(false);
  const [tempPlace, setTempPlace] = useState<SearchResult | null>(null);
  const isEditMode = !!editAlarm.id;
  // 수정 화면에서 아무것도 안 바꾸고 저장하면(특히 참가자가 이동 중) 서버가 참가자 상태/
  // 출발지를 불필요하게 리셋한다 — 원본 스냅샷과 비교해 완전 무변경이면 버튼 자체를 막아 그
  // 요청이 안 나가게 한다. 일반 참가자(방장 아님)는 본인 이동수단만 바뀐다.
  const [originalAlarm, setOriginalAlarm] = useState<GroupAlarm | null>(null);
  const isUnchanged = isEditMode && originalAlarm != null && (
    editAlarm.isCurrentUserHost === false
      ? editAlarm.transport === originalAlarm.transport
      : editAlarm.date === originalAlarm.date
        && editAlarm.ampm === originalAlarm.ampm
        && editAlarm.hour === originalAlarm.hour
        && editAlarm.minute === originalAlarm.minute
        && editAlarm.place === originalAlarm.place
        && editAlarm.place_address === originalAlarm.place_address
        && editAlarm.place_lat === originalAlarm.place_lat
        && editAlarm.place_lng === originalAlarm.place_lng
        && editAlarm.transport === originalAlarm.transport
  );

  useEffect(() => { loadPlaces().catch(() => {}); }, [loadPlaces]);

  // place/date 화면에서 뒤로가기(스와이프 포함)를 하면 edit으로 안 돌아가고 화면이 통째로
  // 닫혀버리는 문제 방지 — place/date에서는 이 핸들러가 먼저 소비해서 edit으로 한 단계만
  // 되돌리고, edit에서는 등록하지 않아 기본 동작(router.back())에 맡긴다.
  useEffect(() => {
    if (view === 'edit') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setView('edit');
      return true;
    });
    return () => sub.remove();
  }, [view]);

  useEffect(() => {
    if (editAppointmentId) {
      openEdit({ ...DEFAULT_ALARM, id: String(editAppointmentId), appointmentId: editAppointmentId });
    } else {
      setEditAlarm({ ...DEFAULT_ALARM, ...targetTimeToAmpmHourMinute(new Date().toISOString()), minute: '00' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const openEdit = async (alarm: GroupAlarm) => {
    // 목적지/날짜/시간은 약속 진행 상태와 무관하게 언제든 수정 가능 — 서버가 수정 시점에
    // 참가자 전원(이동 중이어도) 상태를 새 일정 기준으로 되돌린다.
    setEditAlarm(alarm);
    if (!alarm.appointmentId) return;
    setMemberDetailLoading(true);
    try {
      const [detailRes, profileRes] = await Promise.all([
        appointmentsApi.getAppointment(alarm.appointmentId),
        membersApi.getMyProfile(),
      ]);
      if (detailRes.data) {
        const d = detailRes.data;
        const myMemberId = profileRes.data?.member_id;
        const isCurrentUserHost = myMemberId != null
          ? d.participants.some((p) => p.member_id === myMemberId && p.is_host)
          : true;
        const { ampm, hour, minute } = targetTimeToAmpmHourMinute(d.target_time);
        const me = d.participants.find((p) => p.member_id === myMemberId);
        const resolved: GroupAlarm = {
          ...alarm,
          ampm, hour, minute,
          transport: me ? (me.transport_type === 'TRANSIT' ? 'public' : 'car') : alarm.transport,
          place: d.dest_name,
          place_address: d.dest_address,
          place_lat: d.dest_lat,
          place_lng: d.dest_lng,
          inviteCode: d.invite_code,
          // plan_date는 서비스데이로 정규화돼 target_time 날짜와 다를 수 있다(자정 넘긴
          // 목표시각) — 실제 날짜는 target_time 기준으로 써야 재저장 시 값이 밀리지 않는다.
          date: d.target_time.slice(0, 10),
          isCurrentUserHost,
          members: d.participants.map((p) => ({
            id: String(p.member_id),
            name: p.nickname,
            isMe: p.member_id === myMemberId,
            isHost: p.is_host,
            transport: p.transport_type === 'TRANSIT' ? 'public' : 'car',
          })),
        };
        setEditAlarm(resolved);
        setOriginalAlarm(resolved);
      }
    } catch {} finally {
      setMemberDetailLoading(false);
    }
  };

  // 참가자 참여/탈퇴/추방/이동수단변경/방장수정 FCM 수신 시 상세정보 다시 불러오기
  // (마운트 시 최초 1회는 건너뜀 — 상세화면 진입 시 이미 openEdit이 직접 호출되므로 중복 호출 방지)
  const skipFirstParticipantsSync = useRef(true);
  useEffect(() => {
    if (skipFirstParticipantsSync.current) { skipFirstParticipantsSync.current = false; return; }
    if (editAlarm.appointmentId == null) return;
    openEdit(editAlarm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [participantsVersion[editAlarm.appointmentId ?? -1]]);

  // 약속 삭제/추방 FCM 수신 시 강제 종료 — useAppointmentDeletionGuard()로 공용화됨.
  useAppointmentDeletionGuard(editAlarm.appointmentId);

  const openPlace = () => {
    setTempPlace(editAlarm.place ? {
      id: 'current_dest',
      name: editAlarm.place,
      address: editAlarm.place_address ?? '',
      lat: editAlarm.place_lat,
      lng: editAlarm.place_lng,
      isCurrent: true,
    } : null);
    setView('place');
  };
  const handlePlaceConfirm = () => {
    if (tempPlace?.lat && tempPlace?.lng) {
      setEditAlarm((prev) => ({
        ...prev,
        place: tempPlace.name,
        place_address: tempPlace.address,
        place_lat: tempPlace.lat,
        place_lng: tempPlace.lng,
      }));
      savePlace(tempPlace).catch(() => {});
    }
    setView('edit');
  };

  const handleSave = async () => {
    if (isEditMode) {
      if (!editAlarm.appointmentId) { Alert.alert('수정 실패', '약속 정보를 찾을 수 없습니다.'); return; }
      try {
        const transportType = editAlarm.transport === 'public' ? 'TRANSIT' : 'DRIVING';
        if (editAlarm.isCurrentUserHost === false) {
          // 실패하면 request()가 throw해서 아래 catch가 알림을 띄운다(성공 플래그는 2xx에서
          // 항상 true라 다시 확인할 필요 없음, 아래 동일 패턴 전부 동일 이유).
          await appointmentsApi.updateParticipantTransport(editAlarm.appointmentId, transportType); // 후보 카드 캐시 정리는 updateParticipantTransport가 처리
          alarmService.start({ alarmType: 'group', destination: editAlarm.place, appointmentId: editAlarm.appointmentId, destLat: editAlarm.place_lat, destLng: editAlarm.place_lng, transportMode: toTransportMode(editAlarm.transport === 'car') });
          bumpAlarmVersion();
          router.back();
        } else {
          if (!editAlarm.date) { Alert.alert('날짜를 선택해주세요.'); return; }
          if (!(await checkCoreAlarmPermissions())) return;
          const baseDate = editAlarm.date ?? selectedDate;
          const res = await appointmentsApi.updateAppointment(editAlarm.appointmentId, {
            plan_date: baseDate,
            target_time: toTargetTime(baseDate, editAlarm.ampm, editAlarm.hour, editAlarm.minute),
            dest_name: editAlarm.place,
            dest_address: editAlarm.place_address ?? '',
            dest_lat: editAlarm.place_lat ?? 0,
            dest_lng: editAlarm.place_lng ?? 0,
            transport_type: transportType,
          });
          // 후보 카드 캐시 정리는 updateAppointment가 처리
          if (res.data?.participant_status === 'READY') {
            alarmService.start({ alarmType: 'group', destination: editAlarm.place, appointmentId: editAlarm.appointmentId, destLat: editAlarm.place_lat, destLng: editAlarm.place_lng, transportMode: toTransportMode(editAlarm.transport === 'car') });
          } else if (res.data?.participant_status === 'SCHEDULED' && editAlarm.appointmentId != null) {
            alarmService.stop(undefined, editAlarm.appointmentId);
          }
          bumpAlarmVersion();
          router.back();
        }
      } catch (e) {
        Alert.alert('수정 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
      }
      return;
    }
    if (!editAlarm.date) { Alert.alert('날짜를 선택해주세요.'); return; }
    if (!editAlarm.place) { Alert.alert('목적지를 선택해주세요.'); return; }
    if (!editAlarm.place_lat || !editAlarm.place_lng) { Alert.alert('목적지를 다시 선택해주세요.'); return; }
    if (!(await checkCoreAlarmPermissions())) return;
    try {
      const res = await appointmentsApi.createAppointment({
        plan_date: editAlarm.date,
        target_time: toTargetTime(editAlarm.date, editAlarm.ampm, editAlarm.hour, editAlarm.minute),
        dest_name: editAlarm.place,
        dest_address: editAlarm.place_address ?? '',
        dest_lat: editAlarm.place_lat,
        dest_lng: editAlarm.place_lng,
        transport_type: editAlarm.transport === 'public' ? 'TRANSIT' : 'DRIVING',
      });
      if (res.data) {
        if (res.data.participant_status === 'READY') {
          alarmService.start({ alarmType: 'group', destination: editAlarm.place, appointmentId: res.data.appointment_id, destLat: editAlarm.place_lat, destLng: editAlarm.place_lng, transportMode: toTransportMode(editAlarm.transport === 'car') });
        }
        bumpAlarmVersion();
        router.back();
      } else {
        Alert.alert('저장 실패', '다시 시도해주세요.');
      }
    } catch (e) {
      Alert.alert('저장 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
    }
  };

  const handleKickMember = async (member: Member) => {
    if (!editAlarm.appointmentId) return;
    Alert.alert('참가자 추방', `${member.name}님을 추방하시겠습니까?`, [
      { text: '취소', style: 'cancel' },
      {
        text: '추방', style: 'destructive', onPress: async () => {
          try {
            await appointmentsApi.removeParticipant(editAlarm.appointmentId!, parseInt(member.id));
            bumpAlarmVersion();
            await openEdit(editAlarm);
            Alert.alert('추방 완료', `${member.name}님을 추방했습니다.`);
          } catch (e) {
            Alert.alert('추방 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
          }
        },
      },
    ]);
  };
  const handleLeave = async () => {
    if (!editAlarm.appointmentId) return;
    const myMember = editAlarm.members.find((m) => m.isMe);
    if (!myMember) return;
    Alert.alert('그룹 탈퇴', '그룹에서 탈퇴하시겠습니까?', [
      { text: '취소', style: 'cancel' },
      {
        text: '탈퇴', style: 'destructive', onPress: async () => {
          try {
            await appointmentsApi.removeParticipant(editAlarm.appointmentId!, parseInt(myMember.id));
            bumpAlarmVersion();
            Alert.alert('탈퇴 완료', '그룹에서 탈퇴했습니다.', [
              { text: '확인', onPress: () => router.back() },
            ]);
          } catch (e) {
            Alert.alert('탈퇴 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
          }
        },
      },
    ]);
  };
  const handleDelete = async () => {
    if (!editAlarm.appointmentId) return;
    try {
      await appointmentsApi.deleteAppointment(editAlarm.appointmentId); // 후보 카드 캐시 정리는 deleteAppointment가 처리
      // alarmService.stop()이 내부적으로 ACTIVE_APPOINTMENTS_KEY 제거까지 안전하게(잠금 걸린 채) 처리함
      alarmService.stop(undefined, editAlarm.appointmentId);
      bumpAlarmVersion();
      router.back();
    } catch (e) {
      Alert.alert('삭제 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
    }
  };
  const shareInviteCode = async () => {
    try {
      await Share.share({
        // https 유니버설 링크 — 앱이 설치돼 있으면 탭 한 번에 앱이 열리고 초대코드가 자동 입력된다
        // (app.json의 Android App Links + app/_layout.tsx의 딥링크 리스너 참고).
        message:
          '[GoNow] 모임에 초대되었습니다!\n' +
          '아래 링크를 누르면 그룹에 바로 참여할 수 있어요.\n' +
          `${defaultBaseUrl}/join?code=${editAlarm.inviteCode}`,
      });
    } catch {}
  };

  return (
    <SafeAreaView className="flex-1 bg-card" edges={['top', 'bottom']}>
      {/* ── 수정/추가 화면 ── */}
      {view === 'edit' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => router.back()}>
              <Feather name="x" size={22} className="text-foreground" />
            </TouchableOpacity>
            <Text className="text-base font-semibold text-foreground" numberOfLines={1}>
              {isEditMode
                ? editAlarm.isCurrentUserHost === false ? '그룹 알람 (참여)' : '그룹 알람 수정'
                : '그룹 알람 추가'}
            </Text>
            <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" style={{ backgroundColor: alarmTypeMeta.group.color, opacity: isUnchanged ? 0.4 : 1 }} onPress={handleSave} disabled={isUnchanged}>
              <Feather name="check" size={20} className="text-inverseText" />
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }} showsVerticalScrollIndicator={false}>
            <TouchableOpacity
              className={`flex-row items-center gap-2.5 bg-input rounded-2xl px-[14px] py-[14px] ${editAlarm.isCurrentUserHost === false ? 'opacity-50' : ''}`}
              onPress={() => editAlarm.isCurrentUserHost !== false && setView('date')}
              activeOpacity={editAlarm.isCurrentUserHost !== false ? 0.7 : 1}
            >
              <Feather name="calendar" size={17} color={alarmTypeMeta.group.color} />
              <Text className="flex-1 text-[15px] font-semibold text-foreground">{editAlarm.date ? formatDateLabel(editAlarm.date) : '날짜 선택'}</Text>
              {editAlarm.isCurrentUserHost !== false && <Feather name="chevron-right" size={16} className="text-mutedForeground" />}
            </TouchableOpacity>

            <View
              className={`bg-input rounded-[18px] p-3 mb-4 ${editAlarm.isCurrentUserHost === false ? 'opacity-40' : ''}`}
              pointerEvents={editAlarm.isCurrentUserHost === false ? 'none' : 'auto'}
            >
              <Text className="text-xs font-semibold text-mutedForeground text-center">목표 시각</Text>
              <View className="flex-row bg-input rounded-[14px] overflow-hidden mt-2">
                <View className="flex-1">
                  <WheelPicker items={AMPM} value={editAlarm.ampm} onChange={(v) => setEditAlarm((prev) => ({ ...prev, ampm: v }))} loop={false} />
                </View>
                <View className="flex-1">
                  <WheelPicker items={HOURS} value={editAlarm.hour} onChange={(v) => setEditAlarm((prev) => ({ ...prev, hour: v }))} />
                </View>
                <View className="w-3 items-center justify-center">
                  <Text className="text-xl font-extrabold text-foreground">:</Text>
                </View>
                <View className="flex-1">
                  <WheelPicker items={MINUTES} value={editAlarm.minute} onChange={(v) => setEditAlarm((prev) => ({ ...prev, minute: v }))} />
                </View>
              </View>
            </View>

            {/* 멤버 — 실제 이름/방장 여부는 getAppointment() 상세 조회로만 정확해진다(목록
                API엔 없음). 로딩 중엔 placeholder(가가가(본인) 등) 대신 스피너를 보여준다. */}
            <View className="mb-4">
              <Text className="text-[15px] font-semibold text-foreground mb-2">멤버{!memberDetailLoading && `(${editAlarm.members.length})`}</Text>
              {memberDetailLoading ? (
                <View className="bg-input rounded-xl px-4 py-4 items-center justify-center">
                  <ActivityIndicator />
                </View>
              ) : (
              <View className="bg-input rounded-xl px-4">
                {editAlarm.members.map((member, index) => (
                  <View key={member.id}>
                    <View className="h-[50px] flex-row items-center justify-between">
                      <View className="flex-row items-center">
                        <Text className="text-[15px] text-foreground">{member.name}</Text>
                        {member.isHost && (
                          <MaterialCommunityIcons name="crown" size={14} color={alarmTypeMeta.group.color} style={{ marginLeft: 5 }} />
                        )}
                      </View>
                      <View className="flex-row items-center gap-2">
                        {member.transport === 'public' && (
                          <MaterialCommunityIcons name="bus-side" size={20} color={alarmTypeMeta.group.color} />
                        )}
                        {member.transport === 'car' && (
                          <FontAwesome5 name="car-side" size={18} color={alarmTypeMeta.group.color} />
                        )}
                        {editAlarm.isCurrentUserHost && !member.isHost && (
                          <TouchableOpacity onPress={() => handleKickMember(member)} style={{ marginLeft: 16 }}>
                            <Entypo name="block" size={22} className="text-destructive" />
                          </TouchableOpacity>
                        )}
                      </View>
                    </View>
                    {index < editAlarm.members.length - 1 && (
                      <View className="bg-border" style={{ height: StyleSheet.hairlineWidth }} />
                    )}
                  </View>
                ))}
              </View>
              )}
            </View>

            {/* 목적지 */}
            <View className="mb-4">
              <Text className="text-xs font-semibold text-mutedForeground mb-2">어디로 가시나요?</Text>
              <TouchableOpacity
                className={`flex-row items-center gap-2.5 bg-input rounded-2xl px-[14px] py-[14px] ${editAlarm.isCurrentUserHost === false ? 'opacity-50' : ''}`}
                onPress={openPlace}
                disabled={editAlarm.isCurrentUserHost === false}
                activeOpacity={0.7}
              >
                <Feather name="map-pin" size={17} color={alarmTypeMeta.group.color} />
                <Text className="flex-1 text-[15px] font-semibold text-foreground" numberOfLines={1}>{editAlarm.place || '목적지 선택'}</Text>
                {editAlarm.isCurrentUserHost !== false && <Feather name="chevron-right" size={16} className="text-mutedForeground" />}
              </TouchableOpacity>
            </View>

            {/* 이동수단 */}
            <View className="mb-4">
              <Text className="text-xs font-semibold text-mutedForeground mb-2">이동 수단</Text>
              <SegmentedToggle
                value={editAlarm.transport}
                onChange={(v) => setEditAlarm((prev) => ({ ...prev, transport: v }))}
                options={[
                  { value: 'public', label: '대중교통', icon: (sel) => <MaterialCommunityIcons name="bus-side" size={16} className={sel ? 'text-primaryForeground' : 'text-mutedForeground'} /> },
                  { value: 'car', label: '자가용', icon: (sel) => <FontAwesome5 name="car-side" size={14} className={sel ? 'text-primaryForeground' : 'text-mutedForeground'} /> },
                ]}
              />
            </View>

            {/* 초대코드 — 목록 API엔 없어 getAppointment() 전엔 빈 문자열이다(멤버 섹션과 동일 이유) */}
            {isEditMode && (
              <View className="mb-4">
                <Text className="text-xs font-semibold text-mutedForeground mb-2">초대코드</Text>
                <View className="flex-row items-center gap-2.5 bg-input rounded-2xl px-[14px] py-[14px]">
                  <Feather name="key" size={17} color={alarmTypeMeta.group.color} />
                  {memberDetailLoading ? (
                    <ActivityIndicator size="small" />
                  ) : (
                    <>
                      <Text className="flex-1 text-[15px] font-semibold text-foreground">{editAlarm.inviteCode}</Text>
                      <TouchableOpacity onPress={shareInviteCode}>
                        <Feather name="share" size={17} className="text-mutedForeground" />
                      </TouchableOpacity>
                    </>
                  )}
                </View>
              </View>
            )}

            {isEditMode && editAlarm.isCurrentUserHost === true && (
              <View className="items-center mt-2">
                <TouchableOpacity className="bg-destructive rounded-[24px] py-[14px] px-12" onPress={handleDelete}>
                  <Text className="text-base font-semibold text-inverseText">그룹 삭제</Text>
                </TouchableOpacity>
              </View>
            )}
            {isEditMode && editAlarm.isCurrentUserHost === false && (
              <View className="items-center mt-2">
                <TouchableOpacity className="bg-destructive rounded-[24px] py-[14px] px-12" onPress={handleLeave}>
                  <Text className="text-base font-semibold text-inverseText">그룹 탈퇴</Text>
                </TouchableOpacity>
              </View>
            )}
          </ScrollView>
        </>
      )}

      {/* ── 날짜 선택 화면 ── */}
      {view === 'date' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => setView('edit')}>
              <Feather name="chevron-left" size={22} className="text-foreground" />
            </TouchableOpacity>
            <Text className="text-base font-semibold text-foreground">날짜 선택</Text>
            <View className="w-9" />
          </View>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }} showsVerticalScrollIndicator={false}>
            <MiniCalendar
              selectedDate={editAlarm.date ?? ''}
              onSelectDate={(date) => {
                setEditAlarm((prev) => ({ ...prev, date }));
                setView('edit');
              }}
            />
          </ScrollView>
        </>
      )}

      {/* ── 목적지 선택 화면 ── */}
      {view === 'place' && (
        <>
          <View className="flex-row items-center justify-between px-5 py-4">
            <TouchableOpacity className="w-9 h-9 rounded-full bg-border items-center justify-center" onPress={() => setView('edit')}>
              <Feather name="chevron-left" size={22} className="text-foreground" />
            </TouchableOpacity>
            <Text className="text-base font-semibold text-foreground">목적지</Text>
            <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" style={{ backgroundColor: alarmTypeMeta.group.color }} onPress={handlePlaceConfirm}>
              <Feather name="check" size={20} className="text-inverseText" />
            </TouchableOpacity>
          </View>
          <AddressSearchView
            key={searchKey}
            initialResults={tempPlace?.id === 'current_dest' ? dedupeCurrentAgainstPlaces(tempPlace, places) : places}
            selectedId={tempPlace?.id}
            onSelect={(item) => setTempPlace(item)}
            onDeleteServerPlace={deletePlace}
          />
        </>
      )}
    </SafeAreaView>
  );
}
