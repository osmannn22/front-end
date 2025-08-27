// app.js

const $ = (sel) => document.querySelector(sel);
const statusEl = $("#status");
const roomInput = $("#roomInput");
const joinBtn = $("#joinBtn");
const copyBtn = $("#copyBtn");
const hangupBtn = $("#hangupBtn");
const localVideo = $("#localVideo");
const remoteVideo = $("#remoteVideo");
const messagesEl = $("#messages");
const chatInput = $("#chatInput");
const sendBtn = $("#sendBtn");

let ws;
let pc;
let dataChannel;
let localStream;
let roomId = "";
let isInitiator = false;

const ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  // For production, add TURN here to traverse strict NATs.
];

function setStatus(text) {
  statusEl.textContent = text;
}

function appendMessage(text, who = "sys") {
  const el = document.createElement("li");
  el.className = `message ${who}`;
  el.textContent = text;
  messagesEl.appendChild(el);
  messagesEl.scrollTop = messagesEl.scrollHeight;
}

function randomRoomId() {
  return Math.random().toString(36).slice(2, 8);
}

function wsURL() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  return `${proto}://${location.host}`;
}

function createPeerConnection() {
  pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });

  // Send ICE candidates to the other peer
  pc.onicecandidate = ({ candidate }) => {
    if (candidate) {
      wsSend({ type: "signal", data: { candidate } });
    }
  };

  // Remote tracks
  pc.ontrack = (event) => {
    // Use the first stream for the remote video
    if (remoteVideo.srcObject !== event.streams[0]) {
      remoteVideo.srcObject = event.streams[0];
    }
  };

  // Data channel (for the non-initiator)
  pc.ondatachannel = (e) => {
    dataChannel = e.channel;
    attachDataChannelHandlers();
  };

  pc.onconnectionstatechange = () => {
    setStatus(`Connection: ${pc.connectionState}`);
    if (pc.connectionState === "failed") {
      appendMessage("Peer connection failed.", "sys");
    }
  };

  // Add local tracks
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
}

function attachDataChannelHandlers() {
  if (!dataChannel) return;
  dataChannel.onopen = () => {
    appendMessage("Chat connected. Say hi! 👋", "sys");
    chatInput.disabled = false;
    sendBtn.disabled = false;
  };
  dataChannel.onclose = () => {
    appendMessage("Chat disconnected.", "sys");
    chatInput.disabled = true;
    sendBtn.disabled = true;
  };
  dataChannel.onmessage = (e) => {
    appendMessage(String(e.data), ""); // incoming message
  };
}

function wsSend(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(obj));
  }
}

async function startLocalMedia() {
  if (localStream) return;
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: true,
    });
    localVideo.srcObject = localStream;
  } catch (err) {
    console.error(err);
    appendMessage("Could not access camera/microphone.", "sys");
    throw err;
  }
}

async function startCallFlow() {
  await startLocalMedia();
  if (!pc) createPeerConnection();

  if (isInitiator) {
    // Create chat data channel as initiator
    dataChannel = pc.createDataChannel("chat");
    attachDataChannelHandlers();

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    wsSend({ type: "signal", data: { sdp: pc.localDescription } });
  }
}

function stopCall() {
  if (dataChannel) {
    try {
      dataChannel.close();
    } catch {}
    dataChannel = null;
  }

  if (pc) {
    try {
      pc.close();
    } catch {}
    pc = null;
  }

  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
    localVideo.srcObject = null;
  }

  remoteVideo.srcObject = null;

  if (ws && ws.readyState === WebSocket.OPEN) {
    wsSend({ type: "leave" });
  }

  hangupBtn.disabled = true;
  joinBtn.disabled = false;
  roomInput.disabled = false;
  setStatus("Idle");
}

function autoRoomFromHash() {
  const hash = location.hash.replace("#", "").trim();
  if (hash) {
    roomInput.value = hash;
  }
}

// --- WebSocket setup and message handling ---
function connectSignaling() {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(wsURL());
    ws.onopen = () => resolve();
    ws.onerror = (e) => reject(e);
    ws.onmessage = async (evt) => {
      const msg = JSON.parse(evt.data);

      switch (msg.type) {
        case "created":
          isInitiator = true;
          appendMessage(`Room "${roomId}" created. Waiting for a peer…`, "sys");
          setStatus("Room created");
          hangupBtn.disabled = false;
          break;

        case "joined":
          isInitiator = false;
          appendMessage(`Joined room "${roomId}".`, "sys");
          setStatus("Peer found");
          hangupBtn.disabled = false;
          break;

        case "ready":
          setStatus("Negotiating…");
          // Start local media and (if initiator) create offer
          startCallFlow();
          break;

        case "full":
          appendMessage(
            `Room "${roomId}" is full (only 2 users allowed).`,
            "sys"
          );
          stopCall();
          break;

        case "bye":
          appendMessage("Peer left the room.", "sys");
          stopCall();
          break;

        case "signal":
          if (!pc) {
            await startLocalMedia();
            createPeerConnection();
          }
          if (msg.data?.sdp) {
            const sdp = msg.data.sdp;
            await pc.setRemoteDescription(sdp);
            if (sdp.type === "offer") {
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              wsSend({ type: "signal", data: { sdp: pc.localDescription } });
            }
          } else if (msg.data?.candidate) {
            try {
              await pc.addIceCandidate(msg.data.candidate);
            } catch (err) {
              console.warn("Error adding ICE candidate", err);
            }
          }
          break;
      }
    };
  });
}

// --- UI Handlers ---
joinBtn.addEventListener("click", async () => {
  roomId = roomInput.value.trim() || randomRoomId();
  roomInput.value = roomId;
  location.hash = roomId;

  joinBtn.disabled = true;
  roomInput.disabled = true;
  setStatus("Connecting…");

  try {
    await connectSignaling();
    wsSend({ type: "join", room: roomId });
  } catch (err) {
    console.error(err);
    appendMessage("Could not connect to signaling server.", "sys");
    joinBtn.disabled = false;
    roomInput.disabled = false;
    setStatus("Idle");
  }
});

hangupBtn.addEventListener("click", stopCall);

copyBtn.addEventListener("click", async () => {
  const link = `${location.origin}${
    location.pathname
  }#${roomInput.value.trim()}`;
  try {
    await navigator.clipboard.writeText(link);
    appendMessage("Room link copied to clipboard.", "sys");
  } catch {
    appendMessage("Copy failed. Select and copy manually.", "sys");
  }
});

function sendCurrentMessage() {
  const text = chatInput.value.trim();
  if (!text) return;
  if (dataChannel && dataChannel.readyState === "open") {
    dataChannel.send(text);
    appendMessage(text, "me");
    chatInput.value = "";
    chatInput.focus();
  } else {
    appendMessage("Chat not connected yet.", "sys");
  }
}

sendBtn.addEventListener("click", sendCurrentMessage);
chatInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    sendCurrentMessage();
  }
});

// Auto-fill room from hash on load
autoRoomFromHash();
