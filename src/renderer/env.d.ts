import type { ElectronAPI } from '../shared/types';

declare global {
  interface Window {
    api: ElectronAPI;
  }

  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<
        React.HTMLAttributes<HTMLElement> & {
          src?: string;
          partition?: string;
          preload?: string;
          allowpopups?: boolean | 'true' | 'false';
          useragent?: string;
        },
        HTMLElement
      >;
    }
  }
}

export interface ElectronWebviewElement extends HTMLElement {
  src: string;
  loadURL: (url: string) => Promise<void>;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  stop: () => void;
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  getURL: () => string;
  getWebContentsId: () => number;
}
