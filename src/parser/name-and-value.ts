/**
 * What each place says to a `=` where `:` belongs after a name. It names the place, since a `{` that was meant as a
 * block may be read as an object, and shows a fixed example, never the author's own code (#8114, step 2f).
 */
const colon = (place: string, example: string): string =>
  `${place}, ':' stands between a name and its value, not '=', as in '${example}'.`;

export const EQUALS_FOR_COLON = {
  object: colon("In an object", "{ size: 1 }"),
  dict: colon("In a dict", 'dict{ "tea": 2 }'),
  speaker: colon("In a speaker's block", 'firstName: "Vera"'),
  message: colon("In the options of a message", 'say prose(align: "center") "Hello"'),
  /** A `=` in a call may also be meant as a comparison. */
  call: `${colon("In a call", 'greet(name: "Bo")')} To compare two values, write '=='.`,
  audio: colon("In a call", 'playAudio(file: "sounds/bell.mp3", volume: 0.5)'),
  video: colon("In a call", 'playVideo(file: "videos/intro.mp4", volume: 0.5)'),
  audioCommand: `'playAudio' takes named options only in parentheses. ${colon("There", 'playAudio(file: "sounds/bell.mp3", volume: 0.5)')}`,
  videoCommand: `'playVideo' takes named options only in parentheses. ${colon("There", 'playVideo(file: "videos/intro.mp4", volume: 0.5)')}`,
  popupCommand: `'showPopup' takes options only in parentheses, and its text is called 'message'. ${colon("There", 'showPopup(message: "Ready?", buttonText: "Go")')}`,
  button: colon("In the options of a button", 'showButton "Go on", timeout: 5 s'),
  buttonCall: `'showButton(...)' takes its options inside its parentheses. ${colon("There", 'showButton("Go on", timeout: 5 s)')}`,
  permanentButton: colon(
    "In the options of a button",
    'showPermanentButton "Stop", persist: true { goto stopped }',
  ),
} as const;

/** `{ "tea": 2 }`: an object's names are words, and quoted ones belong to a dict (V30 §15). */
export const QUOTED_OBJECT_NAME = `The names in an object stand without quotes, as in '{ size: 1 }'. A dict takes names in quotes, as in 'dict{ "tea": 2 }'.`;
