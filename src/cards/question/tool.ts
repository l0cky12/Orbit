import { defineTool, type BuiltInTool } from '../../tools.js';
import { ASK_QUESTION, AskQuestion } from './card.js';

export const askQuestionTool = (): BuiltInTool =>
  defineTool({
    name: ASK_QUESTION,
    description:
      'Ask the user one or more multiple-choice questions on a card with buttons. Use it instead of asking in plain text whenever you can name the likely answers. Put everything you need to know on one card, and call no other tool in the same reply. The card ends your turn, and the answer, or the news that the user dismissed the card, arrives as their next message.',
    schema: AskQuestion,
    access: 'safe',
    run: async () => ({ status: 'ok', output: 'The user sees the card. Your turn ends here, and their answer arrives as their next message.' }),
  });
