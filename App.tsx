
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { GoogleGenAI, Modality, LiveServerMessage } from '@google/genai';
import { DetectionType, DetectionEvent, AppState } from './types';
import { createBlob, decode, decodeAudioData } from './utils/audioProcessing';
import Visualizer from './components/Visualizer';

const App: React.FC = () => {
  const [state, setState] = useState<AppState>({
    isListening: false,
    lastDetection: null,
    history: [],
    error: null,
  });

  const [inputTranscription, setInputTranscription] = useState('');
  const [outputTranscription, setOutputTranscription] = useState('');

  // Refs for audio processing
  const audioContextRef = useRef<{
    input: AudioContext;
    output: AudioContext;
  } | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const nextStartTimeRef = useRef<number>(0);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const sessionRef = useRef<any>(null);

  const stopSession = useCallback(() => {
    if (sessionRef.current) {
      sessionRef.current.close();
      sessionRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.input.close();
      audioContextRef.current.output.close();
      audioContextRef.current = null;
    }
    setState(prev => ({ ...prev, isListening: false }));
  }, []);

  const startSession = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      
      const inputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
      const outputCtx = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
      const analyser = inputCtx.createAnalyser();
      analyser.fftSize = 256;
      analyserRef.current = analyser;

      audioContextRef.current = { input: inputCtx, output: outputCtx };

      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });
      
      const sessionPromise = ai.live.connect({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        config: {
          responseModalities: [Modality.AUDIO],
          systemInstruction: `
            You are "SylvanGuard," an advanced AI environmental acoustic monitoring system.
            Your primary objective is to detect and analyze forest sounds for illegal logging activities.
            
            STRICT MONITORING TARGETS:
            1. CHAINSAW: High-pitched buzzing, rhythmic engine sounds.
            2. TREE CUTTING: Cracking wood, loud thuds of falling trees, manual axe strikes.
            3. HUMAN VOICE: Conversations, shouting, or shouting commands often associated with logging teams.
            
            OPERATIONAL PROTOCOL:
            - When you detect a target sound, immediately alert the user via audio. 
            - Describe the sound's intensity and likely distance.
            - If you hear ambient forest sounds (birds, wind), reassure the user that the environment is currently stable.
            - Provide conversational insights about forest conservation if the user asks.
            - Keep your responses professional, vigilant, and alert.
          `,
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Charon' } },
          },
          outputAudioTranscription: {},
          inputAudioTranscription: {},
        },
        callbacks: {
          onopen: () => {
            console.log('Live session opened');
            setState(prev => ({ ...prev, isListening: true, error: null }));
            
            const source = inputCtx.createMediaStreamSource(stream);
            const scriptProcessor = inputCtx.createScriptProcessor(4096, 1, 1);
            
            source.connect(analyser);
            analyser.connect(scriptProcessor);
            scriptProcessor.connect(inputCtx.destination);

            scriptProcessor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              const pcmBlob = createBlob(inputData);
              sessionPromise.then(session => {
                session.sendRealtimeInput({ media: pcmBlob });
              });
            };
          },
          onmessage: async (message: LiveServerMessage) => {
            // Handle Transcription
            if (message.serverContent?.inputTranscription) {
              setInputTranscription(prev => prev + message.serverContent?.inputTranscription?.text);
            }
            if (message.serverContent?.outputTranscription) {
              setOutputTranscription(prev => prev + message.serverContent?.outputTranscription?.text);
            }
            if (message.serverContent?.turnComplete) {
              // Extract detection logic from transcription
              const text = outputTranscription.toUpperCase();
              let detectedType = DetectionType.AMBIENT;
              if (text.includes('CHAINSAW')) detectedType = DetectionType.CHAINSAW;
              else if (text.includes('TREE') || text.includes('FALLING') || text.includes('CRACK')) detectedType = DetectionType.TREE_CUTTING;
              else if (text.includes('VOICE') || text.includes('HUMAN')) detectedType = DetectionType.HUMAN_VOICE;

              if (detectedType !== DetectionType.AMBIENT) {
                const event: DetectionEvent = {
                  timestamp: Date.now(),
                  type: detectedType,
                  confidence: 0.95,
                  description: outputTranscription,
                };
                setState(prev => ({
                  ...prev,
                  lastDetection: event,
                  history: [event, ...prev.history].slice(0, 50),
                }));
              }
              setInputTranscription('');
              setOutputTranscription('');
            }

            // Handle Audio Output
            const base64Audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (base64Audio && audioContextRef.current) {
              const { output } = audioContextRef.current;
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, output.currentTime);
              
              const audioBuffer = await decodeAudioData(decode(base64Audio), output, 24000, 1);
              const source = output.createBufferSource();
              source.buffer = audioBuffer;
              source.connect(output.destination);
              source.addEventListener('ended', () => {
                sourcesRef.current.delete(source);
              });
              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(source);
            }

            // Handle Interrupts
            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(s => s.stop());
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
            }
          },
          onerror: (e) => {
            console.error('Session error:', e);
            setState(prev => ({ ...prev, error: 'Connection failed. Please check your network.' }));
            stopSession();
          },
          onclose: () => {
            console.log('Session closed');
            setState(prev => ({ ...prev, isListening: false }));
          },
        },
      });

      sessionRef.current = await sessionPromise;
    } catch (err: any) {
      console.error('Start error:', err);
      setState(prev => ({ ...prev, error: err.message || 'Could not access microphone.' }));
    }
  };

  const toggleListening = () => {
    if (state.isListening) {
      stopSession();
    } else {
      startSession();
    }
  };

  return (
    <div className="min-h-screen relative flex flex-col bg-[#050801]">
      <div className="scanline" />
      
      {/* Background Ambience */}
      <div className="absolute inset-0 opacity-10 pointer-events-none">
        <div className="absolute inset-0 bg-gradient-to-b from-green-900/20 to-transparent" />
        <div className="w-full h-full bg-[url('https://picsum.photos/1600/1200?blur=10&grayscale')] bg-cover bg-center" />
      </div>

      {/* Header */}
      <header className="z-20 p-6 flex items-center justify-between border-b border-green-900/30 bg-black/40 backdrop-blur-md">
        <div className="flex items-center gap-4">
          <div className="w-10 h-10 rounded-full bg-green-950 border border-green-500 flex items-center justify-center glow-green">
            <svg className="w-6 h-6 text-green-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
            </svg>
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tighter uppercase text-green-500">SylvanGuard AI</h1>
            <p className="text-[10px] mono text-green-800 uppercase tracking-widest">Acoustic Conservation System v2.5</p>
          </div>
        </div>

        <div className="flex items-center gap-4">
          {state.isListening && (
            <div className="flex items-center gap-2 px-3 py-1 bg-green-900/20 border border-green-500/30 rounded-full animate-pulse">
              <div className="w-2 h-2 rounded-full bg-green-500 shadow-[0_0_8px_rgba(34,197,94,1)]" />
              <span className="text-xs font-bold text-green-500 uppercase">Live Feed</span>
            </div>
          )}
          <button
            onClick={toggleListening}
            className={`px-6 py-2 rounded-md font-bold uppercase text-xs transition-all duration-300 ${
              state.isListening 
                ? 'bg-red-600 hover:bg-red-700 text-white shadow-lg glow-red' 
                : 'bg-green-600 hover:bg-green-700 text-black shadow-lg glow-green'
            }`}
          >
            {state.isListening ? 'Cease Ops' : 'Initialize Feed'}
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 z-10 grid grid-cols-1 lg:grid-cols-3 gap-6 p-6 overflow-hidden">
        
        {/* Left Column: Stats & Monitoring */}
        <section className="flex flex-col gap-6">
          <div className="p-4 bg-black/60 border border-green-900/30 rounded-xl">
            <h2 className="text-xs font-bold text-green-700 uppercase mb-4 tracking-widest">Acoustic Spectrogram</h2>
            <Visualizer analyser={analyserRef.current} isActive={state.isListening} />
          </div>

          <div className="p-4 bg-black/60 border border-green-900/30 rounded-xl flex-1">
            <h2 className="text-xs font-bold text-green-700 uppercase mb-4 tracking-widest">Live Detection Node</h2>
            <div className="space-y-4">
              {[
                { label: 'Chainsaw Presence', type: DetectionType.CHAINSAW },
                { label: 'Tree Structural Failure', type: DetectionType.TREE_CUTTING },
                { label: 'Human Intrusion', type: DetectionType.HUMAN_VOICE },
              ].map(indicator => (
                <div key={indicator.type} className="flex items-center justify-between p-3 rounded bg-black/40 border border-green-900/10">
                  <span className="text-sm font-medium text-gray-400">{indicator.label}</span>
                  <div className={`w-3 h-3 rounded-full ${
                    state.lastDetection?.type === indicator.type 
                      ? 'bg-red-500 animate-ping shadow-[0_0_10px_red]' 
                      : 'bg-green-900/20'
                  }`} />
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Center: Conversation & Status */}
        <section className="lg:col-span-1 flex flex-col gap-6">
          <div className="flex-1 bg-black/60 border border-green-900/30 rounded-xl p-6 flex flex-col items-center justify-center text-center">
            {state.lastDetection ? (
              <div className="animate-in fade-in slide-in-from-bottom-4 duration-700">
                <div className="w-24 h-24 mx-auto mb-6 flex items-center justify-center rounded-full bg-red-950/40 border border-red-500 glow-red">
                  <svg className="w-12 h-12 text-red-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                  </svg>
                </div>
                <h3 className="text-2xl font-black text-red-500 uppercase tracking-tighter mb-2">ALERT DETECTED</h3>
                <p className="text-gray-400 text-sm max-w-xs mx-auto mb-4">{state.lastDetection.description}</p>
                <div className="text-[10px] mono text-red-700 uppercase">Timestamp: {new Date(state.lastDetection.timestamp).toLocaleTimeString()}</div>
              </div>
            ) : (
              <div className="opacity-50">
                <div className="w-24 h-24 mx-auto mb-6 flex items-center justify-center rounded-full bg-green-950/20 border border-green-900/40">
                  <svg className="w-12 h-12 text-green-900" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 18.657A8 8 0 016.343 7.343S7 9 9 10c0-2 .5-5 2.986-7C14 5 16.09 5.777 17.656 7.343A7.99 7.99 0 0120 13a7.99 7.99 0 01-2.343 5.657z" />
                  </svg>
                </div>
                <h3 className="text-xl font-bold text-green-900 uppercase tracking-tighter">Monitoring Active</h3>
                <p className="text-green-900/60 text-xs mt-2 uppercase tracking-widest">Quiet in the sector</p>
              </div>
            )}
          </div>

          {state.error && (
            <div className="p-4 bg-red-900/20 border border-red-500/30 rounded-lg text-red-500 text-xs font-bold uppercase text-center">
              {state.error}
            </div>
          )}

          <div className="p-4 bg-black/60 border border-green-900/30 rounded-xl">
             <h2 className="text-xs font-bold text-green-700 uppercase mb-4 tracking-widest">Active Transcription</h2>
             <div className="h-24 overflow-y-auto text-xs mono space-y-2 pr-2 custom-scrollbar">
                {inputTranscription && (
                  <div className="text-gray-500 italic">User: {inputTranscription}</div>
                )}
                {outputTranscription && (
                  <div className="text-green-500 font-medium tracking-tight">AI: {outputTranscription}</div>
                )}
                {!inputTranscription && !outputTranscription && (
                  <div className="text-green-900/40 italic">Waiting for acoustic data...</div>
                )}
             </div>
          </div>
        </section>

        {/* Right Column: Event History */}
        <section className="flex flex-col bg-black/60 border border-green-900/30 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-green-900/30">
            <h2 className="text-xs font-bold text-green-700 uppercase tracking-widest">Telemetry History</h2>
          </div>
          <div className="flex-1 overflow-y-auto p-2 custom-scrollbar">
            {state.history.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center opacity-20">
                <svg className="w-8 h-8 text-green-900 mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <span className="text-[10px] uppercase font-bold text-green-900">No events logged</span>
              </div>
            ) : (
              <div className="space-y-2">
                {state.history.map((event, idx) => (
                  <div key={idx} className="p-3 bg-black/40 border border-green-900/10 rounded flex items-start gap-3">
                    <div className={`mt-1 w-2 h-2 rounded-full shrink-0 ${
                      event.type === DetectionType.CHAINSAW ? 'bg-red-500' : 
                      event.type === DetectionType.HUMAN_VOICE ? 'bg-amber-500' : 'bg-blue-500'
                    }`} />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between mb-1">
                        <span className="text-[10px] font-black uppercase text-gray-500">{event.type.replace('_', ' ')}</span>
                        <span className="text-[10px] mono text-gray-600">{new Date(event.timestamp).toLocaleTimeString()}</span>
                      </div>
                      <p className="text-[11px] text-gray-400 leading-relaxed truncate">{event.description}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </main>

      {/* Footer Info */}
      <footer className="z-20 p-4 flex justify-between items-center border-t border-green-900/20 bg-black/60 backdrop-blur-sm text-[10px] mono text-green-900 uppercase tracking-widest">
        <div>Signal Strength: Stable</div>
        <div>Model: Gemini 2.5 Flash Native Audio</div>
        <div>Location: Restricted Sector Alpha</div>
      </footer>

      <style>{`
        .custom-scrollbar::-webkit-scrollbar {
          width: 4px;
        }
        .custom-scrollbar::-webkit-scrollbar-track {
          background: rgba(0, 0, 0, 0.2);
        }
        .custom-scrollbar::-webkit-scrollbar-thumb {
          background: rgba(34, 197, 94, 0.2);
          border-radius: 10px;
        }
        .custom-scrollbar::-webkit-scrollbar-thumb:hover {
          background: rgba(34, 197, 94, 0.4);
        }
      `}</style>
    </div>
  );
};

export default App;
