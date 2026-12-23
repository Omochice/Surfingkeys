/** Format a timestamp in epoch milliseconds as the user's locale writes date and time. */
function timeStampString(t: number): string {
  const date = new Date();
  date.setTime(t);
  return date.toLocaleString();
}

export { timeStampString };
