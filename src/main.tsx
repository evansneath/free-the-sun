// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Evan Sneath. See LICENSE and NOTICE (Section 7 Additional Terms).

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
