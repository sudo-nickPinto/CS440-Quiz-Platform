// The headline matches how it went: "Great job!" for 1 of 4 felt off.
export function finalHeadline(correct, total) {
  if (!total || correct == null) return "Thanks for playing!";
  const share = correct / total;
  if (share >= 0.8) return "Great job!";
  if (share >= 0.5) return "Nice work!";
  if (share > 0) return "Good effort!";
  return "Thanks for playing!";
}
