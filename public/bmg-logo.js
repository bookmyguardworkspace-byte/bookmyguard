/* BookMyGuard: logo traced from the brand sheet + opening animation.
   Add <script src="bmg-logo.js"></script> just before </body>. */
(() => {
const B='M8.6 8.2L8.0 9.2L8.1 120.5L9.1 128.2L10.6 134.2L12.8 140.0L17.5 148.8L22.9 156.4L30.2 163.4L35.6 167.4L44.5 172.5L57.0 176.2L62.4 176.9L88.9 176.6L94.6 175.4L102.0 172.6L109.0 168.9L118.6 160.2L124.4 152.5L129.5 140.9L130.9 133.0L130.5 121.6L129.5 117.2L126.8 110.0L124.1 105.9L118.0 99.2L112.0 95.5L105.9 93.1L100.4 92.6L60.0 92.6L56.8 93.0L55.4 94.0L55.4 95.6L63.4 115.0L67.8 115.5L98.4 115.6L102.5 117.0L105.8 120.6L108.0 126.6L108.0 132.0L105.1 140.1L102.6 143.6L98.1 148.1L94.9 150.4L90.1 152.4L83.5 153.9L65.9 154.1L60.5 153.1L55.4 151.6L47.4 147.2L39.2 140.1L36.6 136.1L33.4 129.9L31.5 124.5L30.2 116.2L30.4 31.8L32.0 30.2L86.8 30.4L90.1 30.9L94.8 32.9L99.8 37.6L102.1 42.9L102.5 45.0L102.4 49.5L101.6 52.2L99.4 56.1L96.4 59.4L95.9 60.5L96.1 62.1L103.4 76.1L105.9 79.5L107.0 79.6L113.9 74.0L119.0 67.2L122.6 60.4L124.5 52.5L124.9 43.9L124.2 38.6L121.4 30.0L118.5 25.0L114.6 20.0L108.5 14.6L102.1 11.1L94.2 8.5L89.4 7.9L11.2 7.8Z', DOT='M61.9 52.1L55.4 54.4L51.9 58.0L49.6 62.1L49.0 64.8L49.0 69.2L51.8 75.9L55.5 79.6L60.0 81.4L64.6 81.6L70.4 79.9L74.6 76.5L77.4 70.9L77.8 66.4L76.8 61.5L73.0 56.1L69.6 53.5L66.1 52.4Z';
const mark=(cls='')=>`<svg class="bmg-mark ${cls}" viewBox="6 6 127 173" aria-hidden="true"><path class="b" d="${B}" fill="url(#bmg-g)"/><path class="d" d="${DOT}" fill="url(#bmg-g)"/></svg>`;

document.head.insertAdjacentHTML('beforeend',`<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@500;700&display=swap"><style>
.brand-text h1,.phone-wordmark,.bmg-word{font-family:Inter,Arial,sans-serif;font-weight:700;letter-spacing:-.025em}
.brand-text .tagline,.phone-tagline,.bmg-tag{font-family:Inter,Arial,sans-serif;font-weight:500}
.brand-icon,.auth-logo{background:#0D1520;border:0;box-shadow:none;animation:none}
.phone-logo{background:none;border:0;box-shadow:none}
.brand-icon .bmg-mark{height:28px}.auth-logo .bmg-mark{height:31px}.phone-logo .bmg-mark{height:92px}
#bmg-splash{position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;background:#0D1117;cursor:pointer;transition:opacity .6s,visibility .6s}
#bmg-splash.done{opacity:0;visibility:hidden}
#bmg-splash .bmg-mark{height:170px;overflow:visible}
#bmg-splash .b{stroke:#FF6A00;stroke-width:1.6;stroke-dasharray:1;stroke-dashoffset:1;fill-opacity:0;animation:bmgDraw 1.3s ease-in-out .1s forwards,bmgFill .5s 1.3s forwards}
#bmg-splash .d{opacity:0;animation:bmgDot .6s 1.7s forwards}
.bmg-word{font-size:36px;color:#fff;margin-top:26px;animation:bmgUp .6s 2s both}
.bmg-word span{color:#FF6A00}
.bmg-tag{font-size:12px;color:#D1D5DB;letter-spacing:.24em;text-transform:uppercase;animation:bmgUp .6s 2.3s both}
@keyframes bmgDraw{to{stroke-dashoffset:0}}
@keyframes bmgFill{to{fill-opacity:1;stroke-opacity:0}}
@keyframes bmgDot{0%{opacity:0;transform:translateY(-70px)}60%{opacity:1;transform:translateY(4px)}80%{transform:translateY(-3px)}100%{opacity:1;transform:none}}
@keyframes bmgUp{from{opacity:0;transform:translateY(16px)}}
@media (prefers-reduced-motion:reduce){#bmg-splash *{animation-duration:.01s!important;animation-delay:0s!important}}
</style>`);

document.body.insertAdjacentHTML('afterbegin',`<svg width="0" height="0" style="position:absolute"><defs><linearGradient id="bmg-g" gradientUnits="userSpaceOnUse" x1="0" y1="8" x2="0" y2="177"><stop stop-color="#FF8C00"/><stop offset=".55" stop-color="#FF6A00"/><stop offset="1" stop-color="#FF4A00"/></linearGradient></defs></svg>`);

document.querySelectorAll('.brand-icon,.auth-logo,.phone-logo').forEach(el=>el.innerHTML=mark());

document.getElementById('splash')?.remove();
const s=document.createElement('div');
s.id='bmg-splash';
s.innerHTML=mark()+'<div class="bmg-word">BookMy<span>Guard</span></div><div class="bmg-tag">Your Safety. Our Priority.</div>';
s.querySelector('.b').setAttribute('pathLength','1');
document.body.appendChild(s);
const end=()=>{s.classList.add('done');setTimeout(()=>s.remove(),700)};
s.onclick=end;
setTimeout(end,matchMedia('(prefers-reduced-motion:reduce)').matches?800:3400);
})();