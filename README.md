<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>鹈鹕骑自行车 - SVG动画</title>
  <style>
    body {
      margin: 0;
      background: #87CEEB; /* 天空蓝 */
      overflow: hidden;
    }
    svg {
      display: block;
    }

    /* 轮子旋转 */
    @keyframes wheelSpin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    /* 翅膀扇动 */
    @keyframes flap {
      0%, 100% { transform: rotate(-12deg); }
      50% { transform: rotate(12deg); }
    }

    /* 整体前进 */
    @keyframes ride {
      from { transform: translateX(-300px); }
      to { transform: translateX(calc(100vw + 300px)); }
    }

    .wheel-spin {
      animation: wheelSpin 1.5s linear infinite;
      transform-origin: center center;
    }

    .flap-wings {
      animation: flap 0.4s ease-in-out infinite;
      transform-origin: 30px 15px; /* 翅膀根部 */
    }

    .ride-group {
      animation: ride 6s linear infinite;
    }
  </style>
</head>
<body>
  <svg viewBox="0 0 800 400" xmlns="http://www.w3.org/2000/svg">
    <!-- 地面线 -->
    <line x1="0" y1="320" x2="800" y2="320" stroke="#4a3520" stroke-width="3"/>
    <!-- 地面填充 -->
    <rect x="0" y="320" width="800" height="80" fill="#228B22" opacity="0.6"/>

    <!-- 鹈鹕+自行车组 -->
    <g class="ride-group">
      <!-- 自行车后轮 -->
      <g class="wheel-spin" transform="translate(240, 260)">
        <circle cx="0" cy="0" r="40" fill="none" stroke="#333" stroke-width="4"/>
        <!-- 辐条 -->
        <line x1="0" y1="0" x2="35" y2="0" stroke="#666" stroke-width="2"/>
        <line x1="0" y1="0" x2="-35" y2="0" stroke="#666" stroke-width="2"/>
        <line x1="0" y1="0" x2="0" y2="35" stroke="#666" stroke-width="2"/>
        <line x1="0" y1="0" x2="0" y2="-35" stroke="#666" stroke-width="2"/>
        <circle cx="0" cy="0" r="5" fill="#333"/>
      </g>

      <!-- 自行车前轮 -->
      <g class="wheel-spin" transform="translate(340, 260)">
        <circle cx="0" cy="0" r="40" fill="none" stroke="#333" stroke-width="4"/>
        <line x1="0" y1="0" x2="35" y2="0" stroke="#666" stroke-width="2"/>
        <line x1="0" y1="0" x2="-35" y2="0" stroke="#666" stroke-width="2"/>
        <line x1="0" y1="0" x2="0" y2="35" stroke="#666" stroke-width="2"/>
        <line x1="0" y1="0" x2="0" y2="-35" stroke="#666" stroke-width="2"/>
        <circle cx="0" cy="0" r="5" fill="#333"/>
      </g>

      <!-- 自行车车架 -->
      <!-- 下管：从后轮轴到前轮轴 -->
      <line x1="240" y1="260" x2="340" y2="260" stroke="#888" stroke-width="5"/>
      <!-- 上管：从后轮轴上方到前轮轴上方 -->
      <line x1="240" y1="260" x2="340" y2="200" stroke="#888" stroke-width="5"/>
      <!-- 立管：后轮轴到座椅 -->
      <line x1="240" y1="260" x2="230" y2="190" stroke="#888" stroke-width="5"/>
      <!-- 座椅管延伸 -->
      <line x1="230" y1="190" x2="210" y2="170" stroke="#888" stroke-width="4"/>
      <!-- 座椅 -->
      <rect x="195" y="160" width="30" height="10" rx="5" fill="#c00"/>
      <!-- 前叉：前轮轴到车把 -->
      <line x1="340" y1="260" x2="360" y2="200" stroke="#888" stroke-width="5"/>
      <!-- 车把 -->
      <line x1="355" y1="195" x2="375" y2="190" stroke="#888" stroke-width="4"/>
      <line x1="355" y1="195" x2="345" y2="210" stroke="#888" stroke-width="4"/>

      <!-- 踏板（绕中轴旋转，这里简化用矩形） -->
      <g transform="translate(290, 260)">
        <rect x="-5" y="-15" width="10" height="30" fill="#666"/>
        <circle cx="0" cy="0" r="5" fill="#444"/>
      </g>

      <!-- 鹈鹕身体 -->
      <ellipse cx="220" cy="150" rx="35" ry="20" fill="#f0f0f0"/>
      <!-- 鹈鹕头部 -->
      <circle cx="260" cy="130" r="15" fill="#f0f0f0"/>
      <!-- 尖嘴 -->
      <polygon points="275,125 295,118 285,132" fill="#ffa500"/>
      <!-- 眼睛 -->
      <circle cx="266" cy="126" r="3" fill="#000"/>
      <!-- 翅膀 -->
      <g class="flap-wings" transform="translate(220, 150)">
        <path d="M 0,0 Q -25,-15 -40,0 Q -25,15 0,0" fill="#e0e0e0"/>
      </g>
      <!-- 尾巴 -->
      <polygon points="185,160 170,170 180,165" fill="#f0f0f0"/>
    </g>
  </svg>
</body>
</html>