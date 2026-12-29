import { createContext, useContext } from 'react';

export const Context = createContext<any>(null);
export const useApp = () => useContext(Context);
