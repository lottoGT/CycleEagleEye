export const lengths = [10, 14, 18, 14, 16, 20, 18, 16];
export const english = [
  ['Have a support van on your ride?'],
  ['In two minutes,', 'learn how hosts and drivers team up with CycleEagleEye!'],
  [
    'Under Share Links on the event page,',
    'hosts can add up to 10 vans.',
    'Each gets its own invite link and QR code.',
    'Rename or remove a van anytime,',
    'or check if it’s online.',
  ],
  ['No sign-up for drivers!'],
  [
    'Tap “⚙ Traccar” at the top right.',
    'Install the free Traccar Client.',
    'Tap One-Click Setup and enable continuous tracking.',
    'It works with the screen off or navigation running!',
  ],
  ['Ready to go?', 'Tap “Start Sharing” at the top right', 'so everyone can see you on the map!'],
  ['Taking a break or heading home early?', 'Tap “Stop Sharing” to go offline right away.'],
  [
    'The support view opens on a large map.',
    'See the route and every rider at a glance.',
    'Toggle convenience stores, gas stations and cameras.',
    'Tap a camera to see a live street view!',
  ],
  [
    'Pull up the intel sheet',
    'for five tabs.',
    'Riders are sorted by distance.',
    'Your van’s messages appear in blue.',
    'Check roadside CCTV,',
    'weather, wind and live traffic!',
  ],
  ['Once sharing,', 'your van appears in the watch room, on riders’ phones', 'and on Karoo’s native map!'],
  ['Garmin can’t show vans on its map.', 'Keep everyone posted in chat!'],
  ['Tracking stops automatically when the ride ends.', 'Turn off tracking in Traccar to save battery.'],
  ['Keep your eyes on the road.', 'Park before checking your phone!'],
  ['Watch V7 to make your recap video!'],
];

// Two extra subtitle breaks on enumeration marks, after full-sentence synthesis.
export function captionText(zh: string) {
  return zh.replace('排好、', '排好，').replace('CCTV、', 'CCTV，');
}
