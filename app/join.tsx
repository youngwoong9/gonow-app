import { setPendingInviteCode } from '@/src/utils/inviteDeepLink';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';

/**
 * gonow://join?code=... 전용 착지 화면. join.html의 intent:// 우회로 들어오는 경우
 * expo-router 자체의 딥링크 매칭이 이 경로("join")를 처리하는데, 이 파일이 없으면
 * "일치하는 라우트 없음"으로 판단해 +not-found 화면을 먼저 보여준 뒤 _layout.tsx의 수동
 * Linking 리스너가 뒤늦게 메인 화면으로 옮겨서, 뒤로가기 시 +not-found가 히스토리에
 * 남아있던 문제가 있었다. 이 화면이 즉시 이동하면서 그 유령 화면 자체가 안 생긴다.
 * (https://gonow-api.uk/join?code=... 형태는 expo-router가 인식하는 prefix가 아니라서
 * 이 파일과 무관하게 _layout.tsx의 수동 리스너가 그대로 처리한다.)
 *
 * replace/dismissTo가 아니라 dismissAll() + replace를 함께 쓴다(2026-09-05) — 앱이 이미
 * (tabs)에 떠 있는 상태에서 이 딥링크를 타면, expo-router가 이 "join" 라우트를 그 위에 새로
 * 쌓은 뒤(진짜 스택 push) 이 화면이 뜨는 것이라, replace('/(tabs)')는 그 "join" 프레임
 * 하나만 (tabs)로 바꿔치기할 뿐 그 아래 깔려있던 원래 (tabs) 인스턴스는 그대로 남는다 —
 * 그 결과 (tabs)가 스택에 2개 쌓여서, 뒤로가기를 한 번 눌러도 "또 다른 (tabs) 인스턴스"가
 * 나와 앱이 안 꺼지는 것처럼 보였다(겉보기엔 캘린더 화면으로 다시 이동한 것처럼 보임).
 * dismissTo('/(tabs)')만으로는 콜드스타트(백그라운드에서 프로세스가 이미 죽어있다가 이
 * 딥링크로 새로 뜨는 경우)에 스택에 (tabs)가 아직 없어 replace로 조용히 대체되는데, 이때
 * index.tsx의 로그인 리다이렉트가 만든 (tabs) 프레임이 이미 별도로 깔려있는 경우와 겹치면
 * 여전히 2개가 남을 수 있었다(실기기로 반복 재현 시 가끔씩만 실패하는 것으로 확인됨,
 * 콜드/웜스타트 타이밍에 따라 갈림). dismissAll()로 스택 맨 밑까지 무조건 걷어낸 뒤
 * replace로 그 자리를 (tabs)로 확정하면 콜드/웜 어느 경우든 항상 (tabs) 인스턴스가 하나만
 * 남는다.
 */
export default function JoinRedirectScreen() {
  const { code } = useLocalSearchParams<{ code?: string }>();

  useEffect(() => {
    (async () => {
      if (code) await setPendingInviteCode(code);
      router.dismissAll();
      router.replace('/(tabs)');
    })();
  }, [code]);

  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator />
    </View>
  );
}
