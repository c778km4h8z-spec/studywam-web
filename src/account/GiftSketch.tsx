/**
 * 免费 Max 的手绘礼物盒：铅笔描边的纸盒、朱色丝带和蝴蝶结，旁边两颗青、蓝小星，
 * 和等待动效的三色小球是同一组颜色。
 * 纯装饰，对读屏隐藏；铅笔质感借用 AppShell 里 PencilDefs 的滤镜，缺失时退回干净线条。
 * animated：领取成功后盒盖掀开、星星散开；其他状态保持静止。
 * opened：已经领过，盒盖停在掀开的角度（与动画最后一帧一致，动画结束时不会跳回关闭）。
 */
export default function GiftSketch({ size = 120, animated = false, opened = false }: { size?: number; animated?: boolean; opened?: boolean }) {
  return (
    <svg
      className={`max-gift-sketch${animated ? " is-animated" : ""}${opened ? " is-opened" : ""}`}
      width={size}
      height={size * (100 / 120)}
      viewBox="0 0 120 100"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <g filter="url(#pencil-mid)">
        <path className="max-gift-star max-gift-star-qing" d="M14 12 L15.6 18 L21 19.6 L15.6 21.2 L14 27 L12.4 21.2 L7 19.6 L12.4 18 Z" />
        <path className="max-gift-star max-gift-star-pen" d="M106 10 L107.2 14.4 L111.4 15.6 L107.2 16.8 L106 21.2 L104.8 16.8 L100.6 15.6 L104.8 14.4 Z" />
        <path className="max-gift-dot" d="M10 62 l0.1 0.1" />
        {/* 盒身 */}
        <path className="max-gift-paper max-gift-ink" d="M24 47 C44 46 78 45.5 97 45 L95.5 91.5 C72 92.5 46 93 25.5 92.5 Z" />
        <path className="max-gift-ribbon" d="M59.5 46.5 C59.8 62 60.2 78 60.5 92.5" />
        <path className="max-gift-ribbon" d="M24.5 69 C48 68 74 67.2 96.5 66.8" />
        {/* 吊牌 */}
        <path className="max-gift-ink max-gift-thin" d="M95.8 52 C101 55 104 57 107 60" />
        <path className="max-gift-tag" d="M105 58.5 L114.5 63.5 L111 72.5 L101.5 67.5 Z" />
        <path className="max-gift-ink max-gift-thin" d="M106.6 62.2 l0.1 0.1" />
        {/* 盒盖和蝴蝶结一起弹 */}
        <g className="max-gift-lid">
          <path className="max-gift-paper max-gift-ink" d="M17 33.5 C46 32.4 76 31.6 103.5 31.2 L103 46.5 C74 47 45 47.6 18 48 Z" />
          <path className="max-gift-ribbon" d="M59.3 32 C59.4 37 59.4 42 59.6 47" />
          <path className="max-gift-bow" d="M59.5 31.5 C48 11 29 14.5 36.5 26.5 C40.5 32.8 52 33.2 59.5 31.5 Z" />
          <path className="max-gift-bow" d="M59.5 31.5 C70 10.5 91 13.5 83.5 25.5 C79.5 32.2 67 33.2 59.5 31.5 Z" />
          <path className="max-gift-knot" d="M55.8 30.8 C56.8 27.6 62.4 27.6 63.4 30.8 C62.8 34 56.4 34 55.8 30.8 Z" />
          <path className="max-gift-bow" d="M58.5 32.5 C55 36.5 52.5 40 50.5 43.5 M60.5 32.5 C64 36.5 66.5 40 68.8 43" />
        </g>
      </g>
    </svg>
  );
}
