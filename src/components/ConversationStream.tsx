import React, { useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { ChevronDown, ChevronUp, MessageSquare, Volume2 } from 'lucide-react';
import type { Message } from '../types';

interface ConversationStreamProps {
  messages: Message[];
  isLoading: boolean;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onReplayVoice: (text: string) => void;
  isLightMode?: boolean;
  transientSpokenText?: string | null;
  className?: string;
}

function formatMessageTime(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

/** Safely renders simple **bold** inline segments without raw HTML injection. */
function renderFormattedText(content: string): React.ReactNode {
  const parts = content.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const ConversationStream: React.FC<ConversationStreamProps> = ({
  messages,
  isLoading,
  isCollapsed,
  onToggleCollapse,
  onReplayVoice,
  isLightMode = false,
  transientSpokenText = null,
  className = '',
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);

  const visibleCount = messages.length + (transientSpokenText ? 1 : 0);

  useEffect(() => {
    if (isCollapsed) return;
    const raf = requestAnimationFrame(() => {
      if (bottomAnchorRef.current) {
        bottomAnchorRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
      } else if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [messages.length, isLoading, isCollapsed, transientSpokenText]);

  return (
    <div className={`h-full flex-1 min-h-0 flex flex-col pointer-events-none ${className}`}>
      {/* Collapse / Expand Toggle Bar */}
      <div className="flex items-center justify-between gap-2 mb-2.5 shrink-0 pointer-events-auto">
        <button
          type="button"
          id="btn-toggle-conversation-stream"
          onClick={onToggleCollapse}
          aria-expanded={!isCollapsed}
          aria-controls="krisha-inline-conversation-stream"
          className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-xl text-[11px] font-medium whitespace-nowrap shrink-0 backdrop-blur-md border transition-all duration-150 cursor-pointer ${
            isLightMode
              ? 'bg-white/80 hover:bg-white border-slate-200/90 text-slate-700 hover:text-slate-900 shadow-sm'
              : 'bg-[#0b1022]/70 hover:bg-[#101833]/85 border-blue-500/20 hover:border-blue-400/40 text-blue-200/85 hover:text-white shadow-[0_4px_16px_rgba(0,0,0,0.3)]'
          }`}
          title={isCollapsed ? 'Show conversation messages' : 'Hide conversation messages'}
        >
          <MessageSquare className={`w-3.5 h-3.5 shrink-0 ${isLightMode ? 'text-blue-600' : 'text-blue-400'}`} />
          <span>{isCollapsed ? 'Show Messages' : 'Hide Messages'}</span>
          {visibleCount > 0 && (
            <span
              className={`tabular-nums text-[10px] ${
                isLightMode ? 'text-slate-500' : 'text-blue-300/60'
              }`}
            >
              · {visibleCount}
            </span>
          )}
          {isCollapsed ? (
            <ChevronDown className="w-3.5 h-3.5 opacity-75 shrink-0" />
          ) : (
            <ChevronUp className="w-3.5 h-3.5 opacity-75 shrink-0" />
          )}
        </button>
      </div>

      {/* Scrollable Translucent Frosted Message Feed */}
      <AnimatePresence initial={false}>
        {!isCollapsed && (
          <motion.div
            id="krisha-inline-conversation-stream"
            key="conversation-stream-panel"
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
            ref={scrollContainerRef}
            className="w-full sm:w-[450px] sm:-ml-[63px] flex-1 min-h-0 overflow-y-auto nav-scrollbar smooth-scroll pr-1.5 space-y-2.5 pointer-events-auto"
          >
            {messages.length === 0 && !transientSpokenText && !isLoading ? (
              <div
                className={`px-3.5 py-3 rounded-2xl backdrop-blur-md border text-[12px] leading-relaxed ${
                  isLightMode
                    ? 'bg-white/75 border-slate-200/80 text-slate-600'
                    : 'bg-[#0b1022]/65 border-blue-500/20 text-blue-200/70'
                }`}
              >
                Say hello to start a conversation with Krisha.
              </div>
            ) : (
              <>
                {messages.map((msg) => {
                  const isUser = msg.role === 'user';
                  return (
                    <motion.div
                      key={msg.id}
                      initial={{ opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                    >
                      <div
                        className={`max-w-[92%] px-3.5 py-2.5 rounded-2xl backdrop-blur-md border transition-colors duration-300 ${
                          isUser
                            ? isLightMode
                              ? 'bg-slate-100/90 border-slate-300/70 text-slate-900 rounded-tr-sm shadow-[0_4px_14px_rgba(15,23,42,0.05)]'
                              : 'bg-blue-600/20 border-blue-400/25 text-slate-100 rounded-tr-sm shadow-[0_6px_18px_rgba(0,0,0,0.3)]'
                            : isLightMode
                            ? 'bg-white/85 border-slate-200/90 text-slate-800 rounded-tl-sm shadow-[0_6px_18px_rgba(15,23,42,0.07)]'
                            : 'bg-[#0b1022]/75 border-blue-500/20 text-blue-50 rounded-tl-sm shadow-[0_8px_22px_rgba(0,0,0,0.4)]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-3 mb-1">
                          <div
                            className={`flex items-center gap-1.5 text-[10px] tracking-wide ${
                              isUser
                                ? isLightMode
                                  ? 'text-slate-500'
                                  : 'text-blue-300/70'
                                : isLightMode
                                ? 'text-blue-600 font-medium'
                                : 'text-blue-300/85 font-medium'
                            }`}
                          >
                            <span>{isUser ? 'You' : 'Krisha'}</span>
                            <span aria-hidden="true">·</span>
                            <span className="tabular-nums opacity-75">
                              {formatMessageTime(msg.timestamp)}
                            </span>
                          </div>

                          {!isUser && (
                            <button
                              type="button"
                              onClick={() => onReplayVoice(msg.content)}
                              title="Listen to voice"
                              aria-label="Replay Krisha voice"
                              className={`p-1 -mr-1 rounded-md transition-colors duration-150 cursor-pointer ${
                                isLightMode
                                  ? 'text-blue-600/70 hover:text-blue-800 hover:bg-blue-50'
                                  : 'text-blue-400/70 hover:text-blue-200 hover:bg-blue-500/15'
                              }`}
                            >
                              <Volume2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>

                        <p className="text-[12.5px] leading-relaxed whitespace-pre-wrap break-words select-text">
                          {renderFormattedText(msg.content)}
                        </p>
                      </div>
                    </motion.div>
                  );
                })}

                {transientSpokenText && (
                  <motion.div
                    key={`spoken_${transientSpokenText}`}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    className="flex flex-col items-start"
                  >
                    <div
                      className={`max-w-[92%] px-3.5 py-2.5 rounded-2xl rounded-tl-sm backdrop-blur-md border transition-colors duration-300 ${
                        isLightMode
                          ? 'bg-white/85 border-slate-200/90 text-slate-800 shadow-[0_6px_18px_rgba(15,23,42,0.07)]'
                          : 'bg-[#0b1022]/75 border-blue-500/20 text-blue-50 shadow-[0_8px_22px_rgba(0,0,0,0.4)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-3 mb-1">
                        <div
                          className={`flex items-center gap-1.5 text-[10px] tracking-wide ${
                            isLightMode
                              ? 'text-blue-600 font-medium'
                              : 'text-blue-300/85 font-medium'
                          }`}
                        >
                          <span>Krisha</span>
                          <span aria-hidden="true">·</span>
                          <span className="opacity-75">Just now</span>
                        </div>

                        <button
                          type="button"
                          onClick={() => onReplayVoice(transientSpokenText)}
                          title="Listen to voice"
                          aria-label="Replay Krisha voice"
                          className={`p-1 -mr-1 rounded-md transition-colors duration-150 cursor-pointer ${
                            isLightMode
                              ? 'text-blue-600/70 hover:text-blue-800 hover:bg-blue-50'
                              : 'text-blue-400/70 hover:text-blue-200 hover:bg-blue-500/15'
                          }`}
                        >
                          <Volume2 className="w-3 h-3" />
                        </button>
                      </div>

                      <p className="text-[12.5px] leading-relaxed italic whitespace-pre-wrap break-words select-text">
                        "{transientSpokenText}"
                      </p>
                    </div>
                  </motion.div>
                )}

                {isLoading && (
                  <motion.div
                    initial={{ opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="flex flex-col items-start"
                  >
                    <div
                      className={`px-3.5 py-2 rounded-2xl rounded-tl-sm backdrop-blur-md border text-[12px] ${
                        isLightMode
                          ? 'bg-white/80 border-slate-200/90 text-slate-600'
                          : 'bg-[#0b1022]/70 border-blue-500/20 text-blue-200/80'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5">
                        <span>Krisha is thinking</span>
                        <span className="tracking-widest animate-pulse">...</span>
                      </span>
                    </div>
                  </motion.div>
                )}
              </>
            )}
            <div ref={bottomAnchorRef} className="h-1 shrink-0" />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

export default ConversationStream;
