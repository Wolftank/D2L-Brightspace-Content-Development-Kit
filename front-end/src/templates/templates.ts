export const STARTER_TEMPLATES = [
  {
    name: 'Practice quiz',
    description: 'A retryable quiz with feedback and a gradebook score.',
    request: 'Create a [number]-question practice quiz on [topic] for [course]. Give feedback on every answer, let students try again, and send the score to the gradebook.',
  },
  {
    name: 'Flashcards',
    description: 'Flippable, shuffleable cards for ungraded practice.',
    request: "Create flashcards for the key terms in [topic]. Students flip each card to see the definition and can shuffle the deck. This isn't graded.",
  },
  {
    name: 'Matching activity',
    description: 'Match terms and definitions, then check the answers.',
    request: 'Create a matching activity where students match [terms] to [definitions]. Show which matches are right when they check their answers.',
  },
  {
    name: 'Branching scenario',
    description: 'Explore a situation through choices and consequences.',
    request: 'Create a short scenario about [situation] where students make [three] decisions and see the consequences of each choice.',
  },
  {
    name: 'Case study with an answer key',
    description: 'Discussion questions with an instructor-only answer key.',
    request: 'Create a case study on [topic] with [four] discussion questions. Students see the case and the questions, and instructors also see an answer key.',
  },
] as const;
