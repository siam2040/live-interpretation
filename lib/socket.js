'use client';

import { io } from 'socket.io-client';

// One shared connection for the whole browser tab. It connects to the same
// address the page was loaded from, and only when a page calls socket.connect().
export const socket = io({ autoConnect: false });
