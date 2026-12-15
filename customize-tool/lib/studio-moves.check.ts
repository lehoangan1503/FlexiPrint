// Quick check of the sentence reader (npx tsx customize-tool/lib/studio-moves.check.ts). Not part of the app.
import { clampPlan, parseMoveText } from "./studio-moves";

const cases: Array<[string, boolean]> = [
  ["vòng quanh chăn 40 độ sang phải, 4 giây", false],
  ["đẩy vào 30%, 3 giây", false],
  ["lia sang trái 15 độ 5s", false],
  ["nâng cần 50 cm trong 6 giây 30fps", false],
  ["hạ cần máy 0.3 m", false],
  ["lùi ra từ từ", false],
  ["đi từ góc này sang góc kia 5 giây", true],
  ["trượt máy ngang từ phải sang trái 80 cm, 3.6 giây", false],
  ["đi ngang sang phải 0.5 m", false],
  ["bay lượn", false],
];
for (const [t, end] of cases) {
  const p = parseMoveText(t, end);
  console.log(t.padEnd(44), "→", p ? JSON.stringify(clampPlan(p)) : "không hiểu");
}
