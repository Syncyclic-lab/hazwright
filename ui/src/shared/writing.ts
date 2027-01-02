// How this study writes its small numbers, for the boxes too deep in a screen to be handed it.
import { createContext } from 'react';
import { EMPTY_SETUP, type Writing } from '../study/lopa';

export const WritingContext = createContext<Writing>(EMPTY_SETUP);
