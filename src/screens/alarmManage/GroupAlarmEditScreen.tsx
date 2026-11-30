import { useThemeColors } from '@/src/hooks/useThemeColors';
import AddressSearchView, { SearchResult } from '@/src/components/common/AddressSearchView';
import { dedupeCurrentAgainstPlaces } from '@/src/utils/addressSearchHelpers';
import MiniCalendar from '@/src/components/common/MiniCalendar';
import { SegmentedToggle } from '@/src/components/common/SegmentedToggle';
import { WheelPicker } from '@/src/components/common/WheelPicker';
import { createAppointmentsApi } from '@/src/api/appointments';
import { useDisplayedMembers, type Member } from '@/src/components/alarmManage/groupMembers';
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
import { useRouteCandidatesStore } from '@/src/store/routeCandidatesStore';
import { mergeServerAlarm } from '@/src/utils/groupAlarmDraft';
import { dlog } from '@/src/utils/deviceLogger';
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

type Transport = 'public' | 'car';

interface GroupAlarm {
  ampm: string; hour: string; minute: string;
  destName: string; destAddress: string; destLat?: number; destLng?: number;
  members: Member[]; inviteCode: string;
  transport: Transport;
  isCurrentUserHost?: boolean;
  date: string;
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
  ampm: '오전', hour: '7', minute: '00',
  destName: '', destAddress: '', destLat: undefined, destLng: undefined,
  members: [], inviteCode: '',
  transport: 'public',
  date: '',
};

type ViewType = 'edit' | 'place' | 'date';

type Params = { appointmentId?: string; place?: string; ampm?: string; time?: string; transport?: Transport };

// 일간 화면과 전체 목록이 함께 쓰는 그룹 알람 추가/수정 화면. 일간 화면에서는 보고 있던 날짜로 고정하고,
// 전체 목록(dateSelectable)에서는 날짜를 고른다. WheelPicker 스와이프 때문에 바텀시트가 아닌 화면이다.
export default function GroupAlarmEditScreen({ dateSelectable = false }: { dateSelectable?: boolean }) {
  const router = useRouter();
  const params = useLocalSearchParams<Params>();
  const editAppointmentId = params.appointmentId ? Number(params.appointmentId) : undefined;
  const isEditMode = editAppointmentId != null;
  const colors = useThemeColors();
  const alarmTypeMeta = getAlarmTypeMeta(colors);
  const { selectedDate, bumpAlarmVersion } = useCalendarStore();
  const { participantsVersion } = useAppointmentStatusStore();
  const { places, searchKey, loadPlaces, savePlace, deletePlace } = usePlaces();

  const [view, setView] = useState<ViewType>('edit');
  const [editAlarm, setEditAlarm] = useState<GroupAlarm>(() => {
    if (!isEditMode) return { ...DEFAULT_ALARM, ...targetTimeToAmpmHourMinute(new Date().toISOString()), minute: '00' };
    // 목록이 넘겨준 값으로 먼저 채워, 상세 조회가 끝나기 전의 깜빡임을 없앤다
    if (!params.place) return DEFAULT_ALARM;
    const [hour = '7', minute = '00'] = params.time?.split(':') ?? [];
    return { ...DEFAULT_ALARM, destName: params.place, ampm: params.ampm ?? '오전', hour, minute, transport: params.transport ?? 'public' };
  });
  // 멤버·초대코드는 상세 조회로만 알 수 있고 다른 참가자의 행동으로 계속 바뀌어, 캐싱하지 않고
  // 조회 중에는 그 부분만 로딩 표시를 보여준다.
  const [memberDetailLoading, setMemberDetailLoading] = useState(false);
  const displayedMembers = useDisplayedMembers(!isEditMode, editAlarm.members);
  const [tempPlace, setTempPlace] = useState<SearchResult | null>(null);
  // 수정 화면에서 아무것도 안 바꾸고 저장하면(특히 참가자가 이동 중) 서버가 참가자 상태/
  // 출발지를 불필요하게 리셋한다 — 원본 스냅샷과 비교해 완전 무변경이면 버튼 자체를 막아 그
  // 요청이 안 나가게 한다. 일반 참가자(방장 아님)는 본인 이동수단만 바뀐다.
  const [originalAlarm, setOriginalAlarm] = useState<GroupAlarm | null>(null);
  const serverAlarmRef = useRef<GroupAlarm | null>(null);
  const isUnchanged = originalAlarm != null && (
    editAlarm.isCurrentUserHost === false
      ? editAlarm.transport === originalAlarm.transport
      : editAlarm.date === originalAlarm.date
        && editAlarm.ampm === originalAlarm.ampm
        && editAlarm.hour === originalAlarm.hour
        && editAlarm.minute === originalAlarm.minute
        && editAlarm.destName === originalAlarm.destName
        && editAlarm.destAddress === originalAlarm.destAddress
        && editAlarm.destLat === originalAlarm.destLat
        && editAlarm.destLng === originalAlarm.destLng
        && editAlarm.transport === originalAlarm.transport
  );
  // 상세 조회 전에는 좌표와 방장 여부를 몰라, 저장하면 비어 있는 값으로 약속을 덮어쓴다
  const saveDisabled = isEditMode && (originalAlarm == null || isUnchanged);

  useEffect(() => { loadPlaces().catch(() => {}); }, [loadPlaces]);

  // place/date에서 뒤로가기(스와이프 포함)는 edit으로 한 단계만 되돌린다. edit에서는 등록하지 않아
  // 기본 동작(router.back())에 맡긴다.
  useEffect(() => {
    if (view === 'edit') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setView('edit');
      return true;
    });
    return () => sub.remove();
  }, [view]);

  const loadDetail = async () => {
    if (editAppointmentId == null) return;
    setMemberDetailLoading(true);
    try {
      const [detailRes, profileRes] = await Promise.all([
        appointmentsApi.getAppointment(editAppointmentId),
        membersApi.getMyProfile(),
      ]);
      if (!detailRes.data) return;
      const d = detailRes.data;
      const myMemberId = profileRes.data?.member_id;
      const isCurrentUserHost = myMemberId != null
        ? d.participants.some((p) => p.member_id === myMemberId && p.is_host)
        : true;
      const { ampm, hour, minute } = targetTimeToAmpmHourMinute(d.target_time);
      const me = d.participants.find((p) => p.member_id === myMemberId);
      const resolved: GroupAlarm = {
        ampm, hour, minute,
        transport: me ? (me.transport_type === 'TRANSIT' ? 'public' : 'car') : editAlarm.transport,
        destName: d.dest_name,
        destAddress: d.dest_address,
        destLat: d.dest_lat,
        destLng: d.dest_lng,
        inviteCode: d.invite_code,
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
      const previous = serverAlarmRef.current;
      serverAlarmRef.current = resolved;
      // 다른 참가자의 알림으로 다시 읽을 때 저장 전 입력은 남긴다
      setEditAlarm((draft) => (previous ? mergeServerAlarm(draft, previous, resolved) : resolved));
      setOriginalAlarm(resolved);
    } catch (e) {
      dlog('FOREGROUND', `[GroupAlarmEdit] 상세 조회 실패 — appointmentId:${editAppointmentId} reason:${getErrorMessage(e, '알 수 없음')}`);
      Alert.alert('약속 정보 조회 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
    } finally {
      setMemberDetailLoading(false);
    }
  };

  useEffect(() => {
    loadDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 참가자 참여/탈퇴/추방/이동수단변경/방장수정 FCM 수신 시 상세정보 다시 불러오기(최초 조회는 위에서 한다)
  const skipFirstParticipantsSync = useRef(true);
  useEffect(() => {
    if (skipFirstParticipantsSync.current) { skipFirstParticipantsSync.current = false; return; }
    loadDetail();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [participantsVersion[editAppointmentId ?? -1]]);

  const openPlace = () => {
    setTempPlace(editAlarm.destName ? {
      id: 'current_dest',
      name: editAlarm.destName,
      address: editAlarm.destAddress,
      lat: editAlarm.destLat,
      lng: editAlarm.destLng,
      isCurrent: true,
    } : null);
    setView('place');
  };
  const handlePlaceConfirm = () => {
    if (tempPlace?.lat && tempPlace?.lng) {
      setEditAlarm((prev) => ({
        ...prev,
        destName: tempPlace.name,
        destAddress: tempPlace.address,
        destLat: tempPlace.lat,
        destLng: tempPlace.lng,
      }));
      savePlace(tempPlace).catch(() => {});
    }
    setView('edit');
  };

  const startTracking = (appointmentId: number) => {
    alarmService.start({ alarmType: 'group', destination: editAlarm.destName, appointmentId, destLat: editAlarm.destLat, destLng: editAlarm.destLng, transportMode: toTransportMode(editAlarm.transport === 'car') });
  };

  const handleSave = async () => {
    if (saveDisabled) return;
    const date = editAlarm.date || (dateSelectable ? '' : selectedDate);
    const transportType = editAlarm.transport === 'public' ? 'TRANSIT' : 'DRIVING';

    if (editAppointmentId != null) {
      try {
        // 요청 실패는 request()가 throw해서 아래 catch가 알린다
        if (editAlarm.isCurrentUserHost === false) {
          await appointmentsApi.updateParticipantTransport(editAppointmentId, transportType); // 후보 카드 캐시 정리는 updateParticipantTransport가 처리
          startTracking(editAppointmentId);
        } else {
          if (!date) { Alert.alert('날짜를 선택해주세요.'); return; }
          if (!(await checkCoreAlarmPermissions())) return;
          const res = await appointmentsApi.updateAppointment(editAppointmentId, {
            target_time: toTargetTime(date, editAlarm.ampm, editAlarm.hour, editAlarm.minute),
            dest_name: editAlarm.destName,
            dest_address: editAlarm.destAddress,
            dest_lat: editAlarm.destLat ?? 0,
            dest_lng: editAlarm.destLng ?? 0,
            transport_type: transportType,
          });
          // 후보 카드 캐시 정리는 updateAppointment가 처리
          if (res.data?.participant_status === 'READY') startTracking(editAppointmentId);
          else if (res.data?.participant_status === 'SCHEDULED') alarmService.stop(undefined, editAppointmentId);
        }
        bumpAlarmVersion();
        router.back();
      } catch (e) {
        Alert.alert('수정 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
      }
      return;
    }

    if (!date) { Alert.alert('날짜를 선택해주세요.'); return; }
    if (!editAlarm.destName) { Alert.alert('목적지를 선택해주세요.'); return; }
    if (!editAlarm.destLat || !editAlarm.destLng) { Alert.alert('목적지를 다시 선택해주세요.'); return; }
    if (!(await checkCoreAlarmPermissions())) return;
    try {
      const res = await appointmentsApi.createAppointment({
        target_time: toTargetTime(date, editAlarm.ampm, editAlarm.hour, editAlarm.minute),
        dest_name: editAlarm.destName,
        dest_address: editAlarm.destAddress,
        dest_lat: editAlarm.destLat,
        dest_lng: editAlarm.destLng,
        transport_type: transportType,
      });
      if (res.data) {
        if (res.data.participant_status === 'READY') startTracking(res.data.appointment_id);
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
    if (editAppointmentId == null) return;
    Alert.alert('참가자 추방', `${member.name}님을 추방하시겠습니까?`, [
      { text: '취소', style: 'cancel' },
      {
        text: '추방', style: 'destructive', onPress: async () => {
          try {
            await appointmentsApi.removeParticipant(editAppointmentId, parseInt(member.id));
            bumpAlarmVersion();
            await loadDetail();
            Alert.alert('추방 완료', `${member.name}님을 추방했습니다.`);
          } catch (e) {
            Alert.alert('추방 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
          }
        },
      },
    ]);
  };
  const handleLeave = async () => {
    if (editAppointmentId == null) return;
    const myMember = editAlarm.members.find((m) => m.isMe);
    if (!myMember) return;
    Alert.alert('그룹 탈퇴', '그룹에서 탈퇴하시겠습니까?', [
      { text: '취소', style: 'cancel' },
      {
        text: '탈퇴', style: 'destructive', onPress: async () => {
          try {
            await appointmentsApi.removeParticipant(editAppointmentId, parseInt(myMember.id));
            // 본인 탈퇴는 서버가 FCM을 보내지 않아, 여기서 추적과 예약된 출발 알람을 직접 지운다
            alarmService.stop(undefined, editAppointmentId);
            useRouteCandidatesStore.getState().clear(`a_${editAppointmentId}`).catch(() => {});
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
    if (editAppointmentId == null) return;
    try {
      await appointmentsApi.deleteAppointment(editAppointmentId); // 후보 카드 캐시 정리는 deleteAppointment가 처리
      alarmService.stop(undefined, editAppointmentId);
      bumpAlarmVersion();
      router.back();
    } catch (e) {
      Alert.alert('삭제 실패', getErrorMessage(e, '네트워크 오류가 발생했습니다.'));
    }
  };
  const shareInviteCode = async () => {
    try {
      await Share.share({
        // https 링크는 앱이 설치돼 있으면 바로 앱이 열리고 초대코드가 채워진다(app.json App Links, app/join.tsx)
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
            <TouchableOpacity className="w-9 h-9 rounded-full items-center justify-center" style={{ backgroundColor: alarmTypeMeta.group.color, opacity: saveDisabled ? 0.4 : 1 }} onPress={handleSave} disabled={saveDisabled}>
              <Feather name="check" size={20} className="text-inverseText" />
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }} showsVerticalScrollIndicator={false}>
            {dateSelectable && (
              <TouchableOpacity
                className={`flex-row items-center gap-2.5 bg-input rounded-2xl px-[14px] py-[14px] mb-4 ${editAlarm.isCurrentUserHost === false ? 'opacity-50' : ''}`}
                onPress={() => editAlarm.isCurrentUserHost !== false && setView('date')}
                activeOpacity={editAlarm.isCurrentUserHost !== false ? 0.7 : 1}
              >
                <Feather name="calendar" size={17} color={alarmTypeMeta.group.color} />
                <Text className="flex-1 text-[15px] font-semibold text-foreground">{editAlarm.date ? formatDateLabel(editAlarm.date) : '날짜 선택'}</Text>
                {editAlarm.isCurrentUserHost !== false && <Feather name="chevron-right" size={16} className="text-mutedForeground" />}
              </TouchableOpacity>
            )}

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

            {/* 멤버 */}
            <View className="mb-4">
              <Text className="text-[15px] font-semibold text-foreground mb-2">멤버{!memberDetailLoading && `(${displayedMembers.length})`}</Text>
              {memberDetailLoading ? (
                <View className="bg-input rounded-xl px-4 py-4 items-center justify-center">
                  <ActivityIndicator />
                </View>
              ) : (
              <View className="bg-input rounded-xl px-4">
                {displayedMembers.map((member, index) => (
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
                    {index < displayedMembers.length - 1 && (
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
                <Text className="flex-1 text-[15px] font-semibold text-foreground" numberOfLines={1}>{editAlarm.destName || '목적지 선택'}</Text>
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

            {/* 초대코드 */}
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
              selectedDate={editAlarm.date}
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
