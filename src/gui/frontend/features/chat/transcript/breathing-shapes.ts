// 40 × 40 画布，轮廓重心居中、填充面积接近，避免形变时跳位或忽大忽小。
const oval = "M20 10.4C28.29 10.4 35 14.7 35 20C35 25.3 28.29 29.6 20 29.6C11.71 29.6 5 25.3 5 20C5 14.7 11.71 10.4 20 10.4Z";
const triangle = "M17.34 5.91Q20 2.36 22.66 5.91C27.1 11.24 30.65 18.34 32.43 25.44Q33.32 28.99 29.77 29.88C23.55 30.77 16.45 30.77 10.23 29.88Q6.68 28.99 7.57 25.44C9.35 18.34 12.9 11.24 17.34 5.91Z";
const squircle = "M20 8.76C29.36 8.76 31.24 10.64 31.24 20C31.24 29.36 29.36 31.24 20 31.24C10.64 31.24 8.76 29.36 8.76 20C8.76 10.64 10.64 8.76 20 8.76Z";
const pill = "M10.82 14.26L14.26 10.82A10.55 10.55 0 0 1 29.18 25.74L25.74 29.18A10.55 10.55 0 0 1 10.82 14.26Z";
const hexagon = "M17.26 8.39Q20 6.8 22.74 8.39L28.69 11.82Q31.43 13.4 31.43 16.57L31.43 23.43Q31.43 26.6 28.69 28.18L22.74 31.61Q20 33.2 17.26 31.61L11.31 28.18Q8.57 26.6 8.57 23.43L8.57 16.57Q8.57 13.4 11.31 11.82Z";
const pentagon = "M16.85 8.49Q20 6.21 23.15 8.49L29.97 13.45Q33.12 15.74 31.92 19.44L29.31 27.46Q28.11 31.16 24.22 31.16L15.78 31.16Q11.89 31.16 10.69 27.46L8.08 19.44Q6.88 15.74 10.03 13.45Z";

type PetalNode = [radius: number, handle: number];

// 从正上方开始交替排列波峰和波谷。每个节点的两个控制点沿切线对称，保证轮廓平滑。
function petals(count: number, first: PetalNode, second: PetalNode) {
	function point(index: number, direction: -1 | 0 | 1) {
		const [radius, handle] = index % 2 === 0 ? first : second;
		const angle = index * Math.PI / count;
		const x = 20 + radius * Math.sin(angle) + direction * handle * Math.cos(angle);
		const y = 20 - radius * Math.cos(angle) + direction * handle * Math.sin(angle);
		return `${x.toFixed(2)} ${y.toFixed(2)}`;
	}
	let path = `M${point(0, 0)}`;
	for (let i = 0; i < 2 * count; i++) {
		path += `C${point(i, 1)} ${point(i + 1, -1)} ${point(i + 1, 0)}`;
	}
	return `${path}Z`;
}

const quatrefoil = petals(4, [14.67, 3.84], [9, 2.36]);
const cookie6 = petals(6, [13.24, 4.01], [10.07, 1.54]);
const cinquefoil = petals(5, [14.05, 2.94], [9.77, 2.06]);
const cookie4 = petals(4, [9.97, 2.62], [13.54, 5.17]);
const trefoil = petals(3, [14.77, 5.16], [8.86, 3.1]);
const softBurst = petals(10, [13.37, 1.77], [10.55, 1.31]);

// 四叶花与四瓣饼干相隔半轮，末尾回到椭圆以闭合循环。
export const breathingShapes = [
	oval, quatrefoil, triangle, cookie6, squircle, cinquefoil,
	pill, cookie4, hexagon, trefoil, pentagon, softBurst, oval,
];
