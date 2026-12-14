/**
 * Playful last lines for Slack messages, in mrkdwn.
 * Events that may need action, like security alerts and deletions, have none on purpose.
 */
const QUIPS = {
  issue: [
    "A wild issue appeared! :eyes:",
    "The plot thickens. :mag:",
    "Grab a coffee, we've got mail. :coffee:",
    "Who's feeling heroic today? :superhero:",
    "One more for the quest log. :scroll:",
  ],
  pullRequest: [
    "Fresh code, straight out of the oven. :bread:",
    "Reviewers, assemble! :superhero:",
    "Be kind, leave a comment. :speech_balloon:",
    "Those diffs won't read themselves. :nerd_face:",
    "LGTM? Only one way to find out. :thinking_face:",
  ],
  star: [
    "We're basically famous now. :sunglasses:",
    "Somebody has excellent taste. :ok_hand:",
    "Our galaxy keeps growing. :milky_way:",
    "Achievement unlocked! :trophy:",
    "Happy dance time! :dancer:",
  ],
  unstar: [
    "We'll always have the memories. :broken_heart:",
    "It's not you, it's us. :pensive:",
    "Even stars burn out sometimes. :stars:",
    "We're fine. Everything is fine. :fire:",
  ],
  fork: [
    "Sharing is caring. :handshake:",
    "The multiverse expands. :cyclone:",
    "May the forks be with you. :crossed_swords:",
    "They grow up so fast. :baby_chick:",
  ],
  release: [
    "Ship it! :ship:",
    "Pop the confetti! :tada:",
    "To infinity and beyond! :milky_way:",
    "Cake for everyone who helped. :cake:",
    "It's alive! :zap:",
  ],
  newRepository: [
    "That new repo smell. :relieved:",
    "Every great project starts with an empty README. :seedling:",
    "Welcome to the family! :hugging_face:",
    "So many commits ahead of us. :crystal_ball:",
  ],
  archived: [
    "Enjoy your retirement, old friend. :palm_tree:",
    "Thanks for all the commits. :saluting_face:",
    "It belongs in a museum! :classical_building:",
  ],
  bot: [
    "Beep boop, reporting for duty! :saluting_face:",
    "Hello there! I brought emoji. :wave:",
    "I, for one, welcome our new repository. :sparkles:",
  ],
};

/**
 * Pick a line for an event.
 * @param seed the same seed gives the same line, so a retried message does not change
 */
export const quip = (event: keyof typeof QUIPS, seed: string) => {
  const lines = QUIPS[event];
  const sum = Array.from(seed).reduce(
    (total, character) => total + character.charCodeAt(0),
    0,
  );

  return lines[sum % lines.length]!;
};
