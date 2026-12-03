/**
 * Business settings and every message the bot sends.
 * Edit this file to change wording, opening days or slot times.
 */
export const CONFIG = {
  businessName: 'Devlin Carpets & Flooring',
  locale: 'en-GB',
  timeZone: 'Europe/London',
  slotTimes: ['09:00', '11:00', '14:00', '16:00'],
  workingDays: 21, // how many working days ahead customers can book on the calendar
  closedWeekdays: [0], // 0 = Sunday
  slotCapacity: 1, // measuring visits per slot
  sessionTimeoutMin: 30, // idle minutes before a half-finished chat restarts
  rateLimitPerMin: 20, // messages per session (and per IP) per minute
  websiteUrl: 'https://devlin.aairavx.com', // where customers book online (sent in WhatsApp replies)
  whatsappChangeCutoffHours: 12 // customers can't reschedule or cancel on WhatsApp closer to the visit than this
};

/** "Morning (9am to 12pm)" → "in the morning (9am to 12pm)"; a typed time is kept as written. */
export function callWhen(time: string): string {
  return /^(morning|afternoon|evening)/i.test(time) ? `in the ${time.toLowerCase()}` : time;
}

export const CALLBACK_TIMES = [
  { id: 'time_morning', label: 'Morning (9am to 12pm)' },
  { id: 'time_afternoon', label: 'Afternoon (12pm to 5pm)' },
  { id: 'time_evening', label: 'Evening (5pm to 7pm)' }
];

export const MESSAGES = {
  greeting: `Hi! Welcome to ${CONFIG.businessName}. How can we help you today?\n\nType "menu" at any time to start over.`,
  menu: 'How can we help you today?',
  notUnderstood: "Sorry, I didn't understand that. Please choose an option below.",
  pickOption: 'Please choose one of the options below, or type "menu" to start over.',
  timedOut: 'Your previous chat timed out, so we started again.',

  // Request to Measure
  // Shown when the customer picks Request to Measure inside the chat (already greeted).
  measureIntro:
    'How can we help you with our measurement service?\n\nWould you like to book directly with our automated system, or talk to someone before booking?',
  // Shown when the chat is opened from the Request to Measure banner button (first thing they see).
  measureIntroBanner:
    'Hi, how can we help you with our measurement service?\n\nWould you like to book directly with our automated system, or talk to someone before booking?',
  measureTalk:
    'Great, please state your request. If possible, I can answer it, or I can help you schedule a call with someone from our store.',
  stillWantCall: 'Would you still like a call back from our store?',
  noCallNeeded: 'Glad I could help! Is there anything else?',
  callbackPhone: 'What is the best phone number to call you back on?',
  callbackTime: 'And what is the best time to call you back?',
  callbackDone: 'Thanks, great chatting with you! We will call you back as per your scheduled request.',

  // Book directly
  bookIntro: "Let's book your measurement visit. Pick a day on the calendar:",
  pickAnotherDay: 'Pick another day on the calendar:',
  dayFull: 'Sorry, that day just filled up. Please pick another day:',
  noSlots: 'Sorry, there are no free measuring slots in the next few weeks. Choose Talk to someone and we will find a time.',
  askDetails: 'Great. Please fill in your details for the visit:',
  fixDetails: 'Please check the highlighted details:',
  useForm: 'Please fill in your details using the form below.',
  bookedReminder: 'We will send a reminder 24 hours before the visit.',

  // Facilitation Services
  facIntro: 'Please note: independent fitters operate as separate businesses.\n\nWhich service would you like?',
  fitterInfo:
    'Hi, we can help refer you to independent fitters. Any installation services are arranged directly between you and the fitter, although we are happy to help facilitate communication if needed.',
  fitterAsk: 'Please leave your message (what needs fitting and roughly when) and your phone number, and we will share fitter details.',
  fitterDone: 'Thanks! We will be in touch with independent fitter details. Is there anything else?',
  guidanceAsk:
    'Hi, thanks for opting for this service. Please leave your message and your phone number, and one of our reps will come back to you.',
  guidanceDone: 'Thanks! One of our reps will come back to you soon. Is there anything else?',
  askPhoneOnly: 'Thanks. What phone number should we use?',

  // Staff
  staffAskName: 'Happy to connect you with our team. First, what is your name?',
  staffAskPhone: 'Thanks! What phone number can we reach you on?',
  staffAskTime: 'Would you like to chat with our team here now, or shall we call you? Pick a time that suits you.',
  staffAskTopic: 'What would you like to talk about?',
  staffAskOther: 'No problem. Please tell us briefly what you would like to talk about.',
  staffCallBooked: (name: string, phone: string, time: string) =>
    `Thanks, ${name}! One of our team will call you on ${phone} ${callWhen(time)}. Is there anything else we can help with?`,
  staff: 'Connecting you to our team. Someone will reply here shortly. You can keep typing your question.',
  handBack: "You're back with the assistant. How can we help?",

  // Validation
  badName: 'Please enter your name.',
  badPhone: 'That number looks wrong. Please type it with the country code, for example +44 7700 900123.',
  badAddress: 'Please enter the full address, including postcode.',
  badMessage: 'Please type a short message so our team knows how to help.'
};

/**
 * SAMPLE answers used when a customer asks something under "Talk to someone".
 * Replace them with your store's real answers (or plug in an AI model later).
 */
export const FAQ = [
  {
    keys: ['how long', 'duration', 'take long', 'minutes'],
    answer: 'A measurement visit usually takes 30 to 60 minutes, depending on the number of rooms.'
  },
  {
    keys: ['prepare', 'furniture', 'ready', 'clear the'],
    answer: "Please make sure we can reach each room. You don't need to move furniture before the visit."
  },
  {
    keys: ['area', 'postcode', 'cover', 'come to', 'travel'],
    answer: 'We measure within our local area. Share your postcode when booking and we will confirm.'
  },
  {
    keys: ['cost', 'price', 'charge', 'fee', 'free', 'how much'],
    answer: 'Our team will confirm any measuring charge for your area when they call or book you in.'
  }
];

/**
 * WhatsApp booking messages sent as plain text (see chatbot/whatsapp.ts).
 * b = { name: first name, date: 'Tue 2 Dec', time: '14:00', address, ref: 'BK-1004' }
 */
/** link = the customer's visit page (see, reschedule, cancel); '' if it couldn't be made. */
type WaBooking = { name: string; date: string; time: string; address: string; ref: string; link: string };
const manageLine = (b: WaBooking, fallback: string) =>
  b.link ? `View, reschedule or cancel your visit:\n${b.link}\n\nOr just reply to this message.` : fallback;
export const WHATSAPP_TEXT = {
  confirmed: (b: WaBooking) =>
    `Hi ${b.name}, your free home measure with ${CONFIG.businessName} is booked.\n\n` +
    `Date: ${b.date} at ${b.time}\nAddress: ${b.address}\nReference: ${b.ref}\n\n` +
    manageLine(b, 'Need to change it? Just reply to this message.'),
  rescheduled: (b: WaBooking) =>
    `Hi ${b.name}, your home measure ${b.ref} with ${CONFIG.businessName} has been moved.\n\n` +
    `New date: ${b.date} at ${b.time}\nAddress: ${b.address}\n\n` +
    manageLine(b, 'If this time does not suit you, just reply to this message.'),
  cancelled: (b: WaBooking) =>
    `Hi ${b.name}, your home measure ${b.ref} on ${b.date} at ${b.time} has been cancelled.\n\n` +
    'To book a new time, reply to this message or chat with us on our website.'
};

/**
 * WhatsApp message when a customer schedules a call (callback or Talk to staff).
 * c = { name: first name, phone: number we will call, time: 'Morning (9am to 12pm)', topic: 'Carpets' or '' }
 */
export type WaCall = { name: string; phone: string; time: string; topic: string };
export const WHATSAPP_CALL_TEXT = (c: WaCall) =>
  `Hi ${c.name}, thanks for contacting ${CONFIG.businessName}. One of our team will call you on ${c.phone} ${callWhen(c.time)}.\n\n` +
  (c.topic && c.topic !== '-' ? `About: ${c.topic}\n\n` : '') +
  'Need a different time? Just reply to this message.';

/**
 * Self-service menu customers get when they message the WhatsApp number or tap a button
 * (see chatbot/whatsappMenu.ts). Button labels: 20 characters max; list row titles: 24 max.
 * v = { name: first name, ref: 'BK-1004', when: 'Tue 2 Dec at 14:00', address }
 */
type WaVisit = { name: string; ref: string; when: string; address: string };
export const WHATSAPP_MENU = {
  buttons: {
    reschedule: 'Reschedule',
    cancel: 'Cancel visit',
    menu: 'Menu',
    staff: 'Talk to staff',
    book: 'Book a visit',
    bookAgain: 'Book again',
    confirmMove: 'Confirm new time',
    keep: 'Keep old time',
    yesCancel: 'Yes, cancel',
    noKeep: 'No, keep it',
    chooseBooking: 'Choose a visit',
    chooseDay: 'Choose a day',
    chooseTime: 'Choose a time',
    laterDays: 'Later days'
  },
  hello: (name: string) => `Hi ${name}, welcome to ${CONFIG.businessName}. How can we help?`,
  noBooking: (name: string) =>
    `Hi ${name}, we couldn't find an upcoming measuring visit for this WhatsApp number. How can we help?`,
  oneBooking: (v: WaVisit) =>
    `Hi ${v.name}, your home measure ${v.ref} is on ${v.when}.\nAddress: ${v.address}\n\nWhat would you like to do?`,
  pickBooking: (name: string) => `Hi ${name}, you have more than one visit booked. Which one is it about?`,
  pickDay: (v: WaVisit) => `Your visit ${v.ref} is on ${v.when}. Which day would suit you instead?`,
  pickTime: (day: string) => `Which time on ${day}?`,
  confirmMove: (v: WaVisit, newWhen: string) => `Move your home measure ${v.ref} from ${v.when} to ${newWhen}?`,
  moved: (v: WaVisit) => `Done! Your home measure ${v.ref} is now on ${v.when}.\nAddress: ${v.address}\n\nSee you then.`,
  confirmCancel: (v: WaVisit) => `Cancel your home measure ${v.ref} on ${v.when}?`,
  cancelled: (v: WaVisit) => `Your home measure ${v.ref} on ${v.when} is cancelled. You can book a new time whenever you like.`,
  kept: (v: WaVisit) => `No problem, your home measure ${v.ref} stays on ${v.when}.`,
  dayFull: 'Sorry, that day has just filled up. Please choose another day:',
  slotTaken: 'Sorry, that time has just been taken. Please choose another time:',
  noFreeDays: 'Sorry, there are no free measuring times in the next few weeks. Tap Talk to staff and we will find a time for you.',
  tooLate: (v: WaVisit) =>
    `Your visit ${v.ref} is on ${v.when}, which is too close to change here. Tap Talk to staff and we will sort it out.`,
  alreadyCancelled: (ref: string) => `Your home measure ${ref} is already cancelled.`,
  alreadyPassed: (ref: string) => `Your home measure ${ref} has already taken place.`,
  notFound: "Sorry, we couldn't find that visit for this WhatsApp number.",
  book: () =>
    `You can book a free home measure on our website: ${CONFIG.websiteUrl}\n\nOr tap Talk to staff and we will book it for you.`,
  staff: 'Thanks! One of our team will reply here during opening hours. You can type your question now.',
  staffBack: 'You are back with our assistant. Send "menu" at any time for options.',
  notUnderstood: "Sorry, I didn't catch that. Here's what I can help with:"
};
