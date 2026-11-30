import { useEffect, useId, useRef, useState } from 'react';
import { DICE_VISIBILITY } from '../../shared/dice/constants.js';
import { ROLES } from '../../shared/events.js';
import { rollFormula } from '../../shared/dice/roller.js';
import { disconnect, emitDiceRoll, endHostSession, getSocket, notifyHostExitSync, resolveAssetUrl } from '../net/socket.js';
import { isWebRtcUrl, resolveWebRtcAssetBlobUrl } from '../net/webrtcAssets.js';
import { sessionStore, useSession } from '../store/sessionStore.js';
import { notesStore, useNotes } from '../store/notesStore.js';
import { useAssets } from '../store/assetStore.js';
import { useSoundboard } from '../audio/useSoundboard.js';
import { autosave } from '../autosave/index.js';
import { characterDocument } from '../autosave/documents.js';
import Board from './Board.jsx';
import { SessionStatus, LiveRoster, VoiceCallJoinBar } from './SessionStatus.jsx';
import AssetsPanel from './AssetsPanel.jsx';
import ChatPanel from './ChatPanel.jsx';
import DiceTray, { buildTrayFormula } from './DiceTray.jsx';
import Compendium from './Compendium.jsx';
import AutosaveStatus from './AutosaveStatus.jsx';
import InitiativeTracker from './InitiativeTracker.jsx';
import NotesPopup from './NotesPopup.jsx';
import { MinimizedNotesBar, NoteEditorWindow } from './NoteEditorWindow.jsx';
import CharacterSheetPopup from './CharacterSheetPopup.jsx';
import {
  CharacterSheetWindow,
  MinimizedCharacterSheetsBar,
} from './CharacterSheetWindow.jsx';
import Soundboard from './Soundboard.jsx';
import { IconButton, Modal } from './Primitives.jsx';

function ResolvedAssetImg({ src, alt }) {
  const [resolvedSrc, setResolvedSrc] = useState(() => (isWebRtcUrl(src) ? null : src));

  useEffect(() => {
    if (!src) {
      setResolvedSrc(null);
      return undefined;
    }
    if (!isWebRtcUrl(src)) {
      setResolvedSrc(src);
      return undefined;
    }
    let cancelled = false;
    resolveWebRtcAssetBlobUrl(src, getSocket())
      .then((blobUrl) => {
        if (!cancelled) setResolvedSrc(blobUrl);
      })
      .catch(() => {
        if (!cancelled) setResolvedSrc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [src]);

  if (!resolvedSrc) return <p className="notice">Loading asset preview…</p>;
  return <img src={resolvedSrc} alt={alt} />;
}

export default function Tabletop({
  campaign,
  role,
  name,
  userId,
  hostUrl: propHostUrl,
  onScenePersisted,
  onLeave,
  onHostEnded,
}) {
  const [activeExtensionPanel, setActiveExtensionPanel] = useState(null);
  const [openSheetWindows, setOpenSheetWindows] = useState([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [assetTrayCategory, setAssetTrayCategory] = useState(null);
  const [assetManagerOpen, setAssetManagerOpen] = useState(false);
  const [assetManagerTab, setAssetManagerTab] = useState('Scenes');

  const playersOpen = activeExtensionPanel === 'players';
  const sheetOpen = activeExtensionPanel === 'sheet';
  const initiativeOpen = activeExtensionPanel === 'initiative';
  const notesOpen = activeExtensionPanel === 'notes';
  const diceOpen = activeExtensionPanel === 'dice';
  const soundboardOpen = activeExtensionPanel === 'soundboard';

  const hostUrl = role === 'Player' ? (propHostUrl ?? campaign?.hostUrl) : undefined;
  const [scene, setScene] = useState(campaign?.scene || 'Untitled Scene');
  const activeMapName = useSession((state) => state.map?.name);
  useEffect(() => {
    if (activeMapName) {
      setScene(activeMapName);
      onScenePersisted?.(activeMapName);
    }
  }, [activeMapName, onScenePersisted]);
  const [modal, setModal] = useState(null);
  const soundboardId = useId();
  const soundboardContentId = useId();
  const soundboardTrigger = useRef(null);

  const [inspected, setInspected] = useState(null);
  const [die, setDie] = useState(20);
  const [rollMode, setRollMode] = useState('Normal');
  const [count, setCount] = useState(1);
  const [modifier, setModifier] = useState(0);
  const [visibility, setVisibility] = useState('Public');

  const characters = useSession((state) => state.characters);
  const dmRecords = useSession((state) => state.dmRecords);
  const currentUser = useSession((state) => state.currentUser);
  const sessionEndedReason = useSession((state) => state.sessionEndedReason);
  const storeAssets = useAssets((state) => state.assets);
  const openNoteWindows = useNotes((state) => state.openWindows);
  const soundboard = useSoundboard(false);

  const notesOwnerId = userId || currentUser?.id || name;
  const dmRecordsCount = Object.keys(dmRecords || {}).length;
  useEffect(() => {
    if (!notesOwnerId) return;
    void notesStore.getState().loadForOwner(notesOwnerId, {
      importLegacyDm: role === 'DM',
      legacyRecords: Object.values(sessionStore.getState().dmRecords || {}),
    });
  }, [notesOwnerId, role, dmRecordsCount]);

  useEffect(() => {
    if (role !== 'Player' || !sessionEndedReason) return;
    const reason = sessionEndedReason;
    sessionStore.getState().clearSessionEnded();
    if (onHostEnded) onHostEnded(reason);
    else onLeave?.();
  }, [role, sessionEndedReason, onHostEnded, onLeave]);

  useEffect(() => {
    if (role !== 'DM') return undefined;
    const handleBeforeUnload = () => {
      notifyHostExitSync('Host closed the session.');
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [role]);

  function openSheetWindow(characterId) {
    if (!characterId) return;
    setOpenSheetWindows((prev) => {
      const topZ = prev.reduce((max, w) => Math.max(max, w.zIndex || 55), 55) + 1;
      const existing = prev.find((w) => w.characterId === characterId);
      if (existing) {
        return prev.map((w) =>
          w.characterId === characterId
            ? { ...w, minimized: false, zIndex: topZ }
            : w,
        );
      }
      const offset = (prev.length % 5) * 24;
      return [
        ...prev,
        {
          characterId,
          x: 340 + offset,
          y: 78 + offset,
          width: 440,
          height: 360,
          minimized: false,
          zIndex: topZ,
        },
      ];
    });
  }

  function focusSheetWindow(characterId) {
    setOpenSheetWindows((prev) => {
      const topZ = prev.reduce((max, w) => Math.max(max, w.zIndex || 55), 55) + 1;
      return prev.map((w) =>
        w.characterId === characterId ? { ...w, zIndex: topZ } : w,
      );
    });
  }

  function updateSheetWindowBounds(characterId, patch) {
    setOpenSheetWindows((prev) =>
      prev.map((w) =>
        w.characterId === characterId ? { ...w, ...patch } : w,
      ),
    );
  }

  function minimizeSheetWindow(characterId) {
    setOpenSheetWindows((prev) =>
      prev.map((w) =>
        w.characterId === characterId ? { ...w, minimized: true } : w,
      ),
    );
  }

  function closeSheetWindow(characterId) {
    setOpenSheetWindows((prev) =>
      prev.filter((w) => w.characterId !== characterId),
    );
  }

  function inspect(asset, category = 'Characters') {
    setInspected({ name: asset, category });
    setModal('inspect');
  }

  function handleRollFormula(formulaText, trayVisibility = visibility) {
    const result = rollFormula(formulaText);
    if (!result.ok) return result;
    const effectiveVisibility =
      result.roll.visibility === DICE_VISIBILITY.DM ||
      trayVisibility === 'DM only'
        ? DICE_VISIBILITY.DM
        : DICE_VISIBILITY.PUBLIC;
    const roll = { ...result.roll, visibility: effectiveVisibility };
    emitDiceRoll(roll, { senderName: name });
    return { ok: true, roll };
  }

  function closeSoundboard() {
    setActiveExtensionPanel((cur) => (cur === 'soundboard' ? null : cur));
    soundboardTrigger.current?.focus({ preventScroll: true });
  }

  return (
    <div className="tabletop" data-role={role}>
      <div className="tabletop-stage">
        <Board
          displayName={name}
          userId={userId}
          hostUrl={hostUrl}
          campaignId={campaign?.id}
          campaignName={campaign?.name}
          scene={scene}
          role={role}
          playersOpen={playersOpen}
          sheetOpen={sheetOpen}
          initiativeOpen={initiativeOpen}
          notesOpen={notesOpen}
          diceOpen={diceOpen}
          chatOpen={chatOpen}
          soundboardOpen={soundboardOpen}
          soundboardId={soundboardId}
          assetTrayCategory={assetTrayCategory}
          assetManagerOpen={assetManagerOpen}
          onCloseChat={() => setChatOpen(false)}
          onAction={(action, trigger) => {
            if (
              action === 'sheet' ||
              action === 'players' ||
              action === 'initiative' ||
              action === 'notes' ||
              action === 'dice'
            ) {
              setActiveExtensionPanel((cur) => (cur === action ? null : action));
            } else if (action === 'soundboard') {
              soundboardTrigger.current = trigger;
              setActiveExtensionPanel((cur) => (cur === 'soundboard' ? null : 'soundboard'));
            } else if (action === 'home') {
              setModal('leave');
            } else if (action === 'chat') {
              setChatOpen((v) => !v);
            } else {
              setModal(action);
            }
          }}
          onToggleAssetTray={(category) =>
            setAssetTrayCategory((current) =>
              current === category ? null : category,
            )
          }
          onOpenAssetManager={() => {
            if (assetTrayCategory) setAssetManagerTab(assetTrayCategory);
            setAssetManagerOpen((open) => !open);
          }}
          onSelectScene={setScene}
          onInspectAsset={inspect}
          onLeave={onLeave}
        />

        {(playersOpen ||
          sheetOpen ||
          initiativeOpen ||
          diceOpen ||
          soundboardOpen ||
          notesOpen) && (
          <div className="floating-stack-top-left">
            {playersOpen && (
              <aside
                className="floating-popup player-list-window"
                aria-label="Players"
              >
                <header>
                  <h2>Players</h2>
                  <IconButton
                    label="Close players"
                    onClick={() => setActiveExtensionPanel(null)}
                  >
                    ×
                  </IconButton>
                </header>
                <VoiceCallJoinBar />
                <LiveRoster />
                <div className="player-list-footer">
                  <AutosaveStatus />
                  <SessionStatus />
                </div>
              </aside>
            )}

            {sheetOpen && (
              <CharacterSheetPopup
                role={role}
                onOpenSheet={openSheetWindow}
                onClose={() => setActiveExtensionPanel(null)}
              />
            )}

            {initiativeOpen && (
              <InitiativeTracker onClose={() => setActiveExtensionPanel(null)} />
            )}

            {notesOpen && <NotesPopup onClose={() => setActiveExtensionPanel(null)} />}

            {diceOpen && (
              <aside
                className="floating-popup dice-window"
                aria-label="Dice tray"
              >
                <DiceTray
                  rollMode={rollMode}
                  setRollMode={setRollMode}
                  die={die}
                  setDie={setDie}
                  count={count}
                  setCount={setCount}
                  modifier={modifier}
                  setModifier={setModifier}
                  visibility={visibility}
                  setVisibility={setVisibility}
                  role={role}
                  onPrepare={() =>
                    handleRollFormula(
                      buildTrayFormula({ die, count, modifier, rollMode }),
                      visibility,
                    )
                  }
                  onRollFormula={handleRollFormula}
                />
              </aside>
            )}

            {soundboardOpen && (
              <aside
                id={soundboardId}
                className="floating-popup workspace-soundboard"
                aria-label="Soundboard"
                onKeyDown={(event) => {
                  if (event.key === 'Escape' && !event.defaultPrevented) {
                    closeSoundboard();
                  }
                }}
              >
                <header>
                  <h2>Soundboard</h2>
                  <IconButton
                    label="Close soundboard"
                    onClick={closeSoundboard}
                  >
                    ×
                  </IconButton>
                </header>
                <div
                  id={soundboardContentId}
                  className="workspace-soundboard-body"
                >
                  <Soundboard
                    controls={soundboard}
                    canControl={currentUser?.role === ROLES.DM}
                    preview={false}
                  />
                </div>
              </aside>
            )}
          </div>
        )}

        {chatOpen && (
          <div className="floating-stack-right">
            <div className="floating-popup chat-window">
              <ChatPanel
                preview={false}
                name={name}
                hidden={!chatOpen}
                onClose={() => setChatOpen(false)}
              />
            </div>
          </div>
        )}

        <MinimizedNotesBar />
        {openNoteWindows.map((win) => (
          <NoteEditorWindow key={win.noteId} windowState={win} />
        ))}
        <MinimizedCharacterSheetsBar
          windows={openSheetWindows}
          onRestore={openSheetWindow}
          onClose={closeSheetWindow}
        />
        {openSheetWindows.map((win) => (
          <CharacterSheetWindow
            key={win.characterId}
            windowState={win}
            onFocus={focusSheetWindow}
            onChangeBounds={updateSheetWindowBounds}
            onMinimize={minimizeSheetWindow}
            onClose={closeSheetWindow}
          />
        ))}
      </div>

      {role === 'DM' && assetManagerOpen && (
        <Modal
          title="Asset Manager"
          className="asset-manager-modal"
          onClose={() => setAssetManagerOpen(false)}
        >
          <AssetsPanel
            role={role}
            scene={scene}
            category={assetManagerTab}
            onCategoryChange={setAssetManagerTab}
            onScene={setScene}
            onInspect={inspect}
            onClose={() => setAssetManagerOpen(false)}
            inModal
          />
        </Modal>
      )}

      {modal && (
        <Modal
          title={
            {
              leave: role === 'DM' ? 'Return home?' : 'Leave the table?',
              compendium: 'Compendium',
              dice: 'Roll prepared',
              inspect: inspected?.name,
            }[modal]
          }
          onClose={() => setModal(null)}
        >
          {modal === 'leave' && (
            <>
              <p className="leave-prompt">
                {role === 'DM'
                  ? 'Do you wish to leave? The campaign will close.'
                  : 'Do you wish to leave? You may rejoin if you wish.'}
              </p>
              <div className="form-actions leave-actions">
                <button
                  className="primary"
                  onClick={async () => {
                    if (role === 'DM') {
                      await endHostSession('Host ended the session.');
                    } else {
                      disconnect({ forgetIdentity: true });
                    }
                    onLeave();
                  }}
                >
                  Yes
                </button>
                <button onClick={() => setModal(null)}>No</button>
              </div>
            </>
          )}
          {modal === 'compendium' && <Compendium />}
          {modal === 'dice' && (
            <>
              <div className="prepared-dice">
                {buildTrayFormula({ die, count, modifier, rollMode })}
              </div>
              <p>
                {visibility} · {rollMode}
              </p>
              <button
                className="primary"
                onClick={() => {
                  handleRollFormula(
                    buildTrayFormula({ die, count, modifier, rollMode }),
                    visibility,
                  );
                  setModal(null);
                }}
              >
                Roll now
              </button>
            </>
          )}
          {modal === 'inspect' &&
            inspected &&
            (() => {
              const lowerName = (inspected?.name || '').toLowerCase();
              const lowerCat = (inspected?.category || '').toLowerCase();
              const matchedAsset =
                storeAssets.find(
                  (a) =>
                    (a.name || '').toLowerCase() === lowerName &&
                    (!lowerCat || (a.category || '').toLowerCase() === lowerCat),
                ) ||
                storeAssets.find((a) => (a.name || '').toLowerCase() === lowerName);
              const rawUrl =
                matchedAsset?.url ||
                (matchedAsset?.id
                  ? `/assets/${encodeURIComponent(matchedAsset.id)}/file`
                  : null);
              const previewSrc = rawUrl ? resolveAssetUrl(rawUrl) : null;

              return (
                <>
                  {previewSrc ? (
                    <div className="asset-inspect-preview">
                      <ResolvedAssetImg src={previewSrc} alt={inspected.name} />
                    </div>
                  ) : (
                    <p className="notice">No image preview available.</p>
                  )}
                  <dl>
                    <div>
                      <dt>Category</dt>
                      <dd>{inspected.category}</dd>
                    </div>
                    {matchedAsset?.width && matchedAsset?.height && (
                      <div>
                        <dt>Dimensions</dt>
                        <dd>
                          {matchedAsset.width} × {matchedAsset.height} px
                        </dd>
                      </div>
                    )}
                  </dl>
                </>
              );
            })()}
        </Modal>
      )}
    </div>
  );
}
