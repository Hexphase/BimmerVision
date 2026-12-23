// Local display preferences only. Never use this profile as a paired car identity.
(() => {
  'use strict';
  const cars = [
  {
    "id": "g20-3-series-sedan",
    "code": "G20",
    "name": "3 Series Sedan",
    "width": 893,
    "height": 372,
    "base": "assets/garage/base0.webp",
    "paint": "assets/garage/paint0.webp"
  },
  {
    "id": "g21-3-series-touring",
    "code": "G21",
    "name": "3 Series Touring",
    "width": 899,
    "height": 371,
    "base": "assets/garage/base1.webp",
    "paint": "assets/garage/paint1.webp"
  },
  {
    "id": "g80-m3-sedan",
    "code": "G80",
    "name": "M3 Sedan",
    "width": 900,
    "height": 369,
    "base": "assets/garage/base2.webp",
    "paint": "assets/garage/paint2.webp"
  },
  {
    "id": "g81-m3-touring",
    "code": "G81",
    "name": "M3 Touring",
    "width": 914,
    "height": 376,
    "base": "assets/garage/base3.webp",
    "paint": "assets/garage/paint3.webp"
  },
  {
    "id": "f40-1-series-hatchback",
    "code": "F40",
    "name": "1 Series Hatchback",
    "width": 848,
    "height": 373,
    "base": "assets/garage/base4.webp",
    "paint": "assets/garage/paint4.webp"
  },
  {
    "id": "f44-2-series-gran-coupe",
    "code": "F44",
    "name": "2 Series Gran Coupé",
    "width": 888,
    "height": 372,
    "base": "assets/garage/base5.webp",
    "paint": "assets/garage/paint5.webp"
  },
  {
    "id": "g42-2-series-coupe",
    "code": "G42",
    "name": "2 Series Coupé",
    "width": 874,
    "height": 370,
    "base": "assets/garage/base6.webp",
    "paint": "assets/garage/paint6.webp"
  },
  {
    "id": "g87-m2-coupe",
    "code": "G87",
    "name": "M2 Coupé",
    "width": 873,
    "height": 370,
    "base": "assets/garage/base7.webp",
    "paint": "assets/garage/paint7.webp"
  },
  {
    "id": "g22-4-series-coupe",
    "code": "G22",
    "name": "4 Series Coupé",
    "width": 855,
    "height": 361,
    "base": "assets/garage/base8.webp",
    "paint": "assets/garage/paint8.webp"
  },
  {
    "id": "g23-4-series-convertible",
    "code": "G23",
    "name": "4 Series Convertible",
    "width": 867,
    "height": 356,
    "base": "assets/garage/base9.webp",
    "paint": "assets/garage/paint9.webp"
  },
  {
    "id": "g26-4-series-gran-coupe",
    "code": "G26",
    "name": "4 Series Gran Coupé",
    "width": 867,
    "height": 365,
    "base": "assets/garage/base10.webp",
    "paint": "assets/garage/paint10.webp"
  },
  {
    "id": "g26-i4-gran-coupe",
    "code": "G26",
    "name": "i4 Gran Coupé",
    "width": 869,
    "height": 374,
    "base": "assets/garage/base11.webp",
    "paint": "assets/garage/paint11.webp"
  },
  {
    "id": "g82-m4-coupe",
    "code": "G82",
    "name": "M4 Coupé",
    "width": 826,
    "height": 348,
    "base": "assets/garage/base12.webp",
    "paint": "assets/garage/paint12.webp"
  },
  {
    "id": "g83-m4-convertible",
    "code": "G83",
    "name": "M4 Convertible",
    "width": 843,
    "height": 331,
    "base": "assets/garage/base13.webp",
    "paint": "assets/garage/paint13.webp"
  },
  {
    "id": "g29-z4-roadster",
    "code": "G29",
    "name": "Z4 Roadster",
    "width": 827,
    "height": 331,
    "base": "assets/garage/base14.webp",
    "paint": "assets/garage/paint14.webp"
  },
  {
    "id": "u06-2-series-active-tourer",
    "code": "U06",
    "name": "2 Series Active Tourer",
    "width": 808,
    "height": 391,
    "base": "assets/garage/base15.webp",
    "paint": "assets/garage/paint15.webp"
  },
  {
    "id": "g30-5-series-sedan",
    "code": "G30",
    "name": "5 Series Sedan",
    "width": 868,
    "height": 365,
    "base": "assets/garage/base16.webp",
    "paint": "assets/garage/paint16.webp"
  },
  {
    "id": "g31-5-series-touring",
    "code": "G31",
    "name": "5 Series Touring",
    "width": 890,
    "height": 363,
    "base": "assets/garage/base17.webp",
    "paint": "assets/garage/paint17.webp"
  },
  {
    "id": "f90-m5-sedan",
    "code": "F90",
    "name": "M5 Sedan",
    "width": 889,
    "height": 363,
    "base": "assets/garage/base18.webp",
    "paint": "assets/garage/paint18.webp"
  },
  {
    "id": "g32-6-series-gran-turismo",
    "code": "G32",
    "name": "6 Series Gran Turismo",
    "width": 886,
    "height": 375,
    "base": "assets/garage/base19.webp",
    "paint": "assets/garage/paint19.webp"
  },
  {
    "id": "g60-5-series-sedan",
    "code": "G60",
    "name": "5 Series Sedan",
    "width": 873,
    "height": 360,
    "base": "assets/garage/base20.webp",
    "paint": "assets/garage/paint20.webp"
  },
  {
    "id": "g61-5-series-touring",
    "code": "G61",
    "name": "5 Series Touring",
    "width": 900,
    "height": 363,
    "base": "assets/garage/base21.webp",
    "paint": "assets/garage/paint21.webp"
  },
  {
    "id": "g60-i5-sedan",
    "code": "G60",
    "name": "i5 Sedan",
    "width": 824,
    "height": 348,
    "base": "assets/garage/base22.webp",
    "paint": "assets/garage/paint22.webp"
  },
  {
    "id": "g61-i5-touring",
    "code": "G61",
    "name": "i5 Touring",
    "width": 833,
    "height": 351,
    "base": "assets/garage/base23.webp",
    "paint": "assets/garage/paint23.webp"
  },
  {
    "id": "g11-7-series-sedan",
    "code": "G11",
    "name": "7 Series Sedan",
    "width": 866,
    "height": 352,
    "base": "assets/garage/base24.webp",
    "paint": "assets/garage/paint24.webp"
  },
  {
    "id": "g70-7-series-sedan",
    "code": "G70",
    "name": "7 Series Sedan",
    "width": 873,
    "height": 361,
    "base": "assets/garage/base25.webp",
    "paint": "assets/garage/paint25.webp"
  },
  {
    "id": "g70-i7-sedan",
    "code": "G70",
    "name": "i7 Sedan",
    "width": 878,
    "height": 365,
    "base": "assets/garage/base26.webp",
    "paint": "assets/garage/paint26.webp"
  },
  {
    "id": "g16-8-series-gran-coupe",
    "code": "G16",
    "name": "8 Series Gran Coupé",
    "width": 886,
    "height": 341,
    "base": "assets/garage/base27.webp",
    "paint": "assets/garage/paint27.webp"
  },
  {
    "id": "g15-8-series-coupe",
    "code": "G15",
    "name": "8 Series Coupé",
    "width": 879,
    "height": 353,
    "base": "assets/garage/base28.webp",
    "paint": "assets/garage/paint28.webp"
  },
  {
    "id": "g14-8-series-convertible",
    "code": "G14",
    "name": "8 Series Convertible",
    "width": 881,
    "height": 343,
    "base": "assets/garage/base29.webp",
    "paint": "assets/garage/paint29.webp"
  },
  {
    "id": "f92-m8-coupe",
    "code": "F92",
    "name": "M8 Coupé",
    "width": 890,
    "height": 367,
    "base": "assets/garage/base30.webp",
    "paint": "assets/garage/paint30.webp"
  },
  {
    "id": "f93-m8-gran-coupe",
    "code": "F93",
    "name": "M8 Gran Coupé",
    "width": 917,
    "height": 367,
    "base": "assets/garage/base31.webp",
    "paint": "assets/garage/paint31.webp"
  },
  {
    "id": "u11-x1",
    "code": "U11",
    "name": "X1",
    "width": 755,
    "height": 364,
    "base": "assets/garage/base32.webp",
    "paint": "assets/garage/paint32.webp"
  },
  {
    "id": "u11-ix1",
    "code": "U11",
    "name": "iX1",
    "width": 754,
    "height": 366,
    "base": "assets/garage/base33.webp",
    "paint": "assets/garage/paint33.webp"
  },
  {
    "id": "g01-x3",
    "code": "G01",
    "name": "X3",
    "width": 804,
    "height": 381,
    "base": "assets/garage/base34.webp",
    "paint": "assets/garage/paint34.webp"
  },
  {
    "id": "g08-ix3",
    "code": "G08",
    "name": "iX3",
    "width": 805,
    "height": 379,
    "base": "assets/garage/base35.webp",
    "paint": "assets/garage/paint35.webp"
  },
  {
    "id": "g02-x4",
    "code": "G02",
    "name": "X4",
    "width": 828,
    "height": 377,
    "base": "assets/garage/base36.webp",
    "paint": "assets/garage/paint36.webp"
  },
  {
    "id": "f97-x3-m",
    "code": "F97",
    "name": "X3 M",
    "width": 834,
    "height": 399,
    "base": "assets/garage/base37.webp",
    "paint": "assets/garage/paint37.webp"
  },
  {
    "id": "f98-x4-m",
    "code": "F98",
    "name": "X4 M",
    "width": 835,
    "height": 371,
    "base": "assets/garage/base38.webp",
    "paint": "assets/garage/paint38.webp"
  },
  {
    "id": "i20-ix",
    "code": "I20",
    "name": "iX",
    "width": 865,
    "height": 387,
    "base": "assets/garage/base39.webp",
    "paint": "assets/garage/paint39.webp"
  },
  {
    "id": "g05-x5",
    "code": "G05",
    "name": "X5",
    "width": 809,
    "height": 390,
    "base": "assets/garage/base40.webp",
    "paint": "assets/garage/paint40.webp"
  },
  {
    "id": "g06-x6",
    "code": "G06",
    "name": "X6",
    "width": 816,
    "height": 373,
    "base": "assets/garage/base41.webp",
    "paint": "assets/garage/paint41.webp"
  },
  {
    "id": "g07-x7",
    "code": "G07",
    "name": "X7",
    "width": 820,
    "height": 390,
    "base": "assets/garage/base42.webp",
    "paint": "assets/garage/paint42.webp"
  },
  {
    "id": "g09-xm",
    "code": "G09",
    "name": "XM",
    "width": 838,
    "height": 387,
    "base": "assets/garage/base43.webp",
    "paint": "assets/garage/paint43.webp"
  },
  {
    "id": "g05-x5-facelift",
    "code": "G05",
    "name": "X5 Facelift",
    "width": 790,
    "height": 376,
    "base": "assets/garage/base44.webp",
    "paint": "assets/garage/paint44.webp"
  },
  {
    "id": "g06-x6-facelift",
    "code": "G06",
    "name": "X6 Facelift",
    "width": 826,
    "height": 373,
    "base": "assets/garage/base45.webp",
    "paint": "assets/garage/paint45.webp"
  },
  {
    "id": "g07-x7-facelift",
    "code": "G07",
    "name": "X7 Facelift",
    "width": 840,
    "height": 391,
    "base": "assets/garage/base46.webp",
    "paint": "assets/garage/paint46.webp"
  },
  {
    "id": "f95-x5-m",
    "code": "F95",
    "name": "X5 M",
    "width": 818,
    "height": 397,
    "base": "assets/garage/base47.webp",
    "paint": "assets/garage/paint47.webp"
  },
  {
    "id": "g90-m5-sedan",
    "code": "G90",
    "name": "M5 Sedan",
    "width": 906,
    "height": 363,
    "base": "assets/garage/base48.webp",
    "paint": "assets/garage/paint48.webp"
  },
  {
    "id": "g99-m5-touring",
    "code": "G99",
    "name": "M5 Touring",
    "width": 916,
    "height": 362,
    "base": "assets/garage/base49.webp",
    "paint": "assets/garage/paint49.webp"
  },
  {
    "id": "f96-x6-m",
    "code": "F96",
    "name": "X6 M",
    "width": 867,
    "height": 396,
    "base": "assets/garage/base50.webp",
    "paint": "assets/garage/paint50.webp"
  },
  {
    "id": "f91-m8-convertible",
    "code": "F91",
    "name": "M8 Convertible",
    "width": 918,
    "height": 346,
    "base": "assets/garage/base51.webp",
    "paint": "assets/garage/paint51.webp"
  }
];
  const paints = {
  "Deep black": "#08090b",
  "Charcoal gray": "#393e45",
  "Stone gray": "#74797e",
  "Cool silver": "#b9c2ca",
  "Soft ivory": "#f9f2df",
  "Bright white": "#ffffff",
  "Dark navy": "#112d50",
  "Pine green": "#09604c",
  "Warm bronze": "#ae835b",
  "Wine red": "#811f38",
  "Vivid red": "#df202c",
  "Rich blue": "#145ed4"
};
  const key = 'bv.vehicle.v1';
  const byId = id => cars.find(car => car.id === id);
  const initial = {id:'g20-3-series-sedan', name:'330i', year:2022, paint:'Rich blue'};
  let profile = initial;
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (byId(saved?.id) && Object.prototype.hasOwnProperty.call(paints,saved.paint) &&
        typeof saved.name === 'string' && saved.name.length <= 28 &&
        Number.isInteger(saved.year) && saved.year >= 2017 && saved.year <= 2030) profile = saved;
  } catch {}
  window.BVGaragePaint=()=>parseInt(paints[profile.paint].slice(1),16);
  cars.sort((a,b) => a.name.localeCompare(b.name,'en',{numeric:true}));
  // Pass an entry from vehicles.json and an optional absolute asset root URL.
async function loadVehicle(vehicle, root = document.baseURI) {
  async function pixels(path) {
    const image = new Image();
    image.src = new URL(path, root).href;
    await image.decode();
    const surface = document.createElement("canvas");
    surface.width = vehicle.width;
    surface.height = vehicle.height;
    const ctx = surface.getContext("2d");
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, surface.width, surface.height);
  }
  const [base, mask] = await Promise.all([pixels(vehicle.base), pixels(vehicle.paint)]);
  const output = new ImageData(base.width, base.height);
  return function render(canvas, hex) {
    if (!/^#[a-f0-9]{6}$/i.test(hex)) throw new Error("Expected #RRGGBB");
    const [r,g,b] = hex.slice(1).match(/../g).map(x => parseInt(x,16)/255);
    // Compress shadow contrast for high-reflectance paint.
    const lift = 0.85 * Math.pow(Math.min(r,g,b), 3);
    const data = output.data, original = base.data;
    for (let i=0; i<data.length; i+=4) {
      const raw = mask.data[i];
      const m = raw * (1 + lift * (1 - raw / 255));
      data[i] = original[i]+r*m;
      data[i+1] = original[i+1]+g*m;
      data[i+2] = original[i+2]+b*m;
      data[i+3] = original[i+3];
    }
    if (canvas.width !== base.width) canvas.width=base.width;
    if (canvas.height !== base.height) canvas.height=base.height;
    canvas.getContext("2d").putImageData(output,0,0);
  }
}

  // Keep only the most recently requested pair of decoded layers.
  let cachedId, pending;
  function renderer(car) {
    if (car.id !== cachedId) {
      cachedId = car.id;
      pending = loadVehicle(car).catch(error => {
        if (cachedId === car.id) cachedId = null;
        throw error;
      });
    }
    return pending;
  }
  if (document.body?.classList.contains('phone')) renderer(byId(profile.id)).catch(()=>{});
  const markup = `<style>
    :host{display:block;width:100%;flex:none;min-width:0;line-height:1.3;letter-spacing:normal;text-transform:none}
    *{box-sizing:border-box}button,select,input{font:inherit;color:inherit;cursor:pointer;border:0}
    button{background:none;display:grid;place-items:center;padding:0;min-height:44px}
    .card{position:relative;text-align:center;color:inherit;padding:14px 0 12px}
    .model{font-size:23px;font-weight:700;letter-spacing:-.6px;margin:0 43px 4px;overflow-wrap:anywhere}
    .meta,.finish{font-size:13px;color:inherit;font-weight:500}
    .meta{opacity:.78}
    .finish{color:inherit;display:flex;gap:8px;align-items:center;justify-content:center}
    .gear{position:absolute;top:6px;right:0;width:44px;color:inherit;background:#8292a526;border:1px solid #8292a533;border-radius:50%}
    canvas{display:block;width:100%;height:auto;object-fit:contain;max-height:208px;filter:drop-shadow(0 8px 5px #0004) drop-shadow(0 0 1px #ffffff35);margin:12px auto 17px}
    dialog{color-scheme:dark;background:#1b1e24;color:#fff;border:1px solid #ffffff20;border-radius:22px;width:min(94vw,450px);max-width:100%;padding:0;max-height:94vh;max-height:94dvh;overscroll-behavior:contain;box-shadow:0 20px 100px #0006}
    :host-context(.phone) form{padding-bottom:calc(20px + max(48px,var(--safe-bottom,0px)))}
    dialog::backdrop{background:#020610bd;backdrop-filter:blur(6px)}
    form{padding:16px clamp(12px,4vw,24px) calc(22px + var(--safe-bottom,env(safe-area-inset-bottom,0px)))}
    .row{display:flex;align-items:center;justify-content:space-between;gap:10px}
    .heading{font-size:20px;font-weight:700}
    #cancel{font-size:15px;color:#91caff}
    #preview{height:clamp(100px,21vh,186px);padding:10px}
    label,.paint{display:block;font-size:14px;font-weight:600;min-width:0;text-align:left}
    .row label:first-child{flex:1}.year{width:86px}
    select,input{background:#292f39;display:block;width:100%;padding:9px 8px;font-size:16px;font-weight:400;border:1px solid #ffffff20;border-radius:10px;min-height:44px;margin:6px 0 14px}
    input{cursor:text}#finish{font-size:14px;color:#c8cfd9}
    #swatches{display:grid;grid-template-columns:repeat(6,1fr);margin:8px 0 16px;gap:5px 0}
    i{display:block;width:34px;height:34px;border-radius:50%;background:linear-gradient(150deg,#ffffff70,transparent 45%,#0004),var(--paint);box-shadow:inset 0 0 0 1px #929cac80}
    .finish i{width:14px;height:14px}
    [aria-pressed=true] i{outline:2px solid #58b0ff;outline-offset:3px}
    #save{background:#086de1;color:white;font-weight:600;width:100%;border-radius:11px;min-height:48px}
    button:disabled{opacity:.48}.notice{font-size:13px;color:#ffdea1}
    @media(max-width:480px){dialog{width:100%;margin:auto auto 0;border-radius:22px 22px 0 0}}
  </style>
  <section class="card">
    <div class="model"></div><div class="meta"></div>
    <button type="button" class="gear" aria-label="Customize vehicle" title="Customize vehicle"><!-- @license lucide-static v0.468.0 - ISC -->
<svg
  class="lucide lucide-settings"
  xmlns="http://www.w3.org/2000/svg"
  width="24"
  height="24"
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="2"
  stroke-linecap="round"
  stroke-linejoin="round"
>
  <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
  <circle cx="12" cy="12" r="3" />
</svg>
</button>
    <canvas id="vehicle"></canvas><div class="finish"><i></i><span></span></div>
    <div role="status" class="notice"></div>
  </section>
  <dialog aria-label="Customize vehicle"><form>
    <div class="row"><span class="heading">Customize vehicle</span><button id="cancel" type="button">Cancel</button></div>
    <canvas id="preview"></canvas>
    <label>Vehicle model<select id="model"></select></label>
    <div class="row"><label>Display name<input maxlength="28" required id="name"></label>
      <label class="year">Year<input type="number" min="2017" max="2030" required id="year"></label></div>
    <div class="row"><span class="paint">Exterior paint</span><span id="finish"></span></div>
    <div id="swatches"></div><div id="error" class="notice" role="status"></div>
    <button id="save">Save changes</button>
  </form></dialog>`;
  class Garage extends HTMLElement {
    connectedCallback() {
      if (!this.shadowRoot) this.setup();
      this.observer.observe(this);
      this.updateProfile();
    }
    disconnectedCallback() { this.observer.disconnect(); }
    setup() {
      const root = this.attachShadow({mode:'open'});
      root.innerHTML = markup;
      const get = selector => root.querySelector(selector);
      const modal=get('dialog'), model=get('#model'), save=get('#save'), name=get('#name'), year=get('#year');
      let draft, draw, serial=0, visible=false;
      const refresh = async () => {
        const car = byId(profile.id);
        get('.model').textContent='BMW '+profile.name;
        get('.meta').textContent=[profile.year, car.name, car.code].join(' · ');
        get('.finish span').textContent=profile.paint;
        get('.finish i').style.setProperty('--paint',paints[profile.paint]);
        const ticket=++serial;
        try {
          const render=await renderer(car);
          if(ticket===serial) render(get('#vehicle'),paints[profile.paint]);
        } catch { get('.notice').textContent='Vehicle image unavailable.'; }
      };
      this.observer = new ResizeObserver(entries => {
        const shown=entries[entries.length-1].contentRect.width > 0;
        if (shown && !visible) refresh();
        visible=shown;
      });
      for(const car of cars) model.add(new Option(car.name+' · '+car.code,car.id));
      function paint(color) {
        draft=color;
        get('#finish').textContent=color;
        for(const button of get('#swatches').children) button.setAttribute('aria-pressed',button.title===draft);
        if(draw) draw(get('#preview'),paints[draft]);
      }
      for(const [title,hex] of Object.entries(paints)){
        const b=document.createElement('button');
        b.title=title; b.type='button'; b.setAttribute('aria-label',title);
        b.style.setProperty('--paint',hex); b.append(document.createElement('i'));
        b.onclick=()=>paint(title);
        get('#swatches').append(b);
      }
      let request=0;
      async function preview() {
        const ticket=++request;
        save.disabled=true; draw=null; get('#error').textContent='';
        get('#preview').style.visibility='hidden';
        try {
          const render=await renderer(byId(model.value));
          if(ticket!==request)return;
          draw=render; paint(draft); save.disabled=false;
          get('#preview').style.visibility='visible';
        } catch {if(ticket===request)get('#error').textContent='Unable to load this model. Try another vehicle.'}
      }
      model.onchange=()=>{
        name.value=model.value===profile.id?profile.name:byId(model.value).name;
        preview();
      };
      get('.gear').onclick=()=>{
        model.value=profile.id; name.value=profile.name; year.value=profile.year;
        paint(profile.paint); modal.showModal(); modal.scrollTop=0; preview();
      };
      get('#cancel').onclick=()=>modal.close();
      modal.onclose=()=>{request++;draw=null};
      get('form').onsubmit=e=>{
        e.preventDefault();
        if(!draw || !name.value.trim()){get('#error').textContent='Enter a display name.';return;}
        profile={id:model.value,name:name.value.trim(),year:Number(year.value),paint:draft};
        get('.notice').textContent='';
        try {localStorage.setItem(key,JSON.stringify(profile))}
        catch {get('.notice').textContent='Saved for this session only.'}
        modal.close();
        window.dispatchEvent(new Event('bimmervision:garage-paint'));
        document.querySelectorAll('bv-garage').forEach(el=>el.updateProfile?.());
      };
      this.updateProfile=()=>{visible=this.offsetWidth>0;if(visible)refresh()};
    }
  }
  customElements.define('bv-garage', Garage);
})();

// Both web entry points use the same existing playback handlers and storage.
document.addEventListener('DOMContentLoaded', () => {
  for (const [sourceId, mirrorId] of [['webContinuePlayback','bvMirrorAdvance'],['advancedDetailsToggle','bvMirrorDiagnostics']]) {
    const original = document.getElementById(sourceId);
    const mirror = document.getElementById(mirrorId);
    if (!original || !mirror) continue;
    const sync = () => { mirror.checked = original.checked; };
    original.addEventListener('change',sync);
    mirror.addEventListener('change',()=>{
      original.checked = mirror.checked;
      original.dispatchEvent(new Event('change',{bubbles:true}));
    });
    sync();
    window.addEventListener('pageshow',sync);
  }
});

/*
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

*/
