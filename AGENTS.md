# AimGuard development policy

- The existing local browser app (`ui/` and `aimguard/local_*`) is the primary product. Keep it independently usable.
- The public website lives separately in `website/`. It must not require or modify the local app to load.
- Build and verify new analysis features in the local app first. Port stable features to the website afterward. This includes future demo replay and navigation to suspicious moments; do not present these as already implemented.
- Website parser inspection is not detection. Browser scoring must not be enabled or described as equivalent until feature extraction and score parity against known local development examples have been checked.
- Preserve frozen model weights, thresholds, source receipts and the original detector environment. Never relax checks or silently replace the established detector to facilitate a browser port.
- Do not publish local demo files, player identities, private analysis outputs or evaluation reports. Do not document, commit or publish the stopped evaluation without new explicit authorization.
- Stage only files for the current task. Leave unrelated untracked research scripts and tests untouched.
