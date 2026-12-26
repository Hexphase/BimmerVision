// Paired browsers open the drive list directly. Share one dismissal with Home.
(() => {
  const home = document.querySelector('#welcomeIntro .mobile-app');
  const link = home.querySelector('a');
  const platform = navigator.userAgentData?.platform;
  const android = platform === 'Android' || /\bAndroid\b/i.test(navigator.userAgent);
  const apple = /^(iOS|iPadOS|macOS)$/i.test(platform) || /\b(iPhone|iPad|Macintosh)\b/i.test(navigator.userAgent);
  const action = '.mobile-app-action span';
  let bannerText = 'iPhone, iPad & Android beta';
  if (android || apple) {
    home.querySelector('.mobile-app-benefit').textContent = 'Replay four camera views and save clips offline.';
    if (android) {
      link.hash = 'android-beta';
      home.querySelector(action).textContent = 'Join Android beta';
      bannerText = 'Join the Android beta';
    } else {
      link.href = 'https://apps.apple.com/app/id6839821631';
      home.querySelector(action).textContent = 'App Store';
      bannerText = 'Download on the App Store';
    }
  }

  const banner = home.cloneNode(true);
  banner.querySelector(action).textContent = bannerText;
  document.querySelector('.library-access').before(banner);
  const key = 'bimmervision.mobileAppDismissed';
  const manager = window.BVSourceManager;
  let dismissed = false;

  function update() {
    const source = manager.source;
    home.hidden = dismissed || source?.nativeApp === true;
    banner.hidden = home.hidden || source?.kind !== 'car';
  }

  function restore() {
    try { dismissed ||= sessionStorage.getItem(key) === '1'; } catch (_) {}
    update();
  }

  for (const card of [home, banner]) {
    const close = card.querySelector('button');
    close.hidden = false;
    close.addEventListener('click', () => {
      dismissed = true;
      update();
      try { sessionStorage.setItem(key, '1'); } catch (_) {}
      const next = card === home ? '.dashboard-actions a, .dashboard-actions button' : '#libraryChangeSourceBtn';
      document.querySelector(next).focus({preventScroll:true});
    });
  }
  manager.subscribe(update);
  window.addEventListener('pageshow', restore);
  restore();
})();
