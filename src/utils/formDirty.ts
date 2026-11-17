// 반복 요일처럼 순서가 의미 없는 string[] 비교용 — 토글 순서에 따라 배열 순서가 달라질 수
// 있어 단순 배열 동등 비교(JSON.stringify 등)로는 "값은 같은데 순서만 다른" 경우를 변경으로
// 오판한다.
export function sameStringSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v) => b.includes(v));
}
