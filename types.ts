
export enum DetectionType {
  NONE = 'NONE',
  CHAINSAW = 'CHAINSAW',
  TREE_CUTTING = 'TREE_CUTTING',
  HUMAN_VOICE = 'HUMAN_VOICE',
  AMBIENT = 'AMBIENT'
}

export interface DetectionEvent {
  timestamp: number;
  type: DetectionType;
  confidence: number;
  description: string;
}

export interface AppState {
  isListening: boolean;
  lastDetection: DetectionEvent | null;
  history: DetectionEvent[];
  error: string | null;
}
