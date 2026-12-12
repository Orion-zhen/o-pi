/** 小数秒转为定时器和 SDK 接受的整数毫秒，避免浮点误差导致截断。 */
export function milliseconds(seconds: number): number {
	return Math.round(seconds * 1000);
}
