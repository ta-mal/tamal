/** The brand's tamal, without the square of the app icon. Decoration: the word "Tamal" is beside it. */
export function Logo() {
  return (
    <svg className="brand-mark" viewBox="146 78 220 346" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id="side-tamal" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#F2DBB3" />
          <stop offset="100%" stopColor="#D4AE74" />
        </linearGradient>
        <linearGradient id="front-tamal" x1="15%" y1="0%" x2="85%" y2="100%">
          <stop offset="0%" stopColor="#FFFDF8" />
          <stop offset="60%" stopColor="#FBEED4" />
          <stop offset="100%" stopColor="#EDD09E" />
        </linearGradient>
        <clipPath id="clip-tamal">
          <path
            d="M 164 108
               C 178 96, 200 90, 224 90
               Q 282 90 336 102
               C 345 104, 349 112, 348 124
               C 341 206, 340 296, 344 382
               C 345 395, 338 403, 326 406
               Q 262 418 202 412
               C 178 408, 166 398, 166 382
               C 164 294, 162 200, 158 122
               C 158 114, 160 110, 164 108 Z"
          />
        </clipPath>
      </defs>
      <g transform="rotate(5 256 256)">
        <g clipPath="url(#clip-tamal)">
          <rect x="148" y="80" width="212" height="350" fill="url(#front-tamal)" />

          <path
            d="M 150 96 L 194 90 C 190 198, 192 306, 198 416 L 150 416 Z"
            fill="url(#side-tamal)"
          />

          <path
            d="M 194 94 C 190 198, 192 304, 198 410"
            fill="none"
            stroke="#C89E64"
            strokeOpacity="0.45"
            strokeWidth="3"
          />

          <path
            d="M 314 96 C 310 198, 310 302, 314 414 L 358 414 L 358 96 Z"
            fill="#EAD0A3"
            opacity="0.55"
          />
          <path
            d="M 314 102 C 310 190, 310 270, 313 360"
            fill="none"
            stroke="#C99E62"
            strokeOpacity="0.45"
            strokeWidth="3"
            strokeLinecap="round"
          />

          <g
            stroke="#D6B078"
            strokeOpacity="0.42"
            strokeWidth="3.2"
            strokeLinecap="round"
            fill="none"
          >
            <path d="M 224 98 L 224 148" />
            <path d="M 264 95 L 264 136" />
            <path d="M 296 98 L 296 144" />
            <path d="M 230 342 L 229 402" />
            <path d="M 296 340 L 297 398" />
          </g>
        </g>

        <path
          d="M 266 296 L 244 340 Q 242 345 247 347 L 253 349 Q 258 350 260 345 L 272 308 L 284 345 Q 286 350 291 349 L 297 347 Q 302 345 300 340 L 278 296 Z"
          fill="#FFF8EC"
          stroke="#C89F68"
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
        <path
          d="M 162 274 Q 178 282 195 284 Q 270 292 345 278 C 349 278 349 298 345 299 Q 270 313 195 305 Q 178 303 162 294 C 158 292 158 274 162 274 Z"
          fill="#FFFFFF"
          stroke="#C89F68"
          strokeWidth="2.5"
        />
        <rect
          x="258"
          y="280"
          width="28"
          height="22"
          rx="10"
          fill="#FFFDF8"
          stroke="#C89F68"
          strokeWidth="2.5"
        />

        <g fill="#1E1B4B">
          <ellipse cx="247" cy="204" rx="13" ry="23" />
          <ellipse cx="294" cy="204" rx="11" ry="22" />
        </g>
        <g fill="#FFFFFF">
          <circle cx="251" cy="193" r="4.5" />
          <circle cx="297" cy="193" r="4" />
        </g>
      </g>
    </svg>
  );
}
