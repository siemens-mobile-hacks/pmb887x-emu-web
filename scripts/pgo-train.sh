# qemu's PGO training, shared by platforms/android/scripts/build-android-qemu.sh and
# platforms/desktop/scripts/build-desktop.sh (doc/native/android.md section 3, doc/native/native-ui.md
# section 10): the page's presets (site/features/fullflashes.js), each file pinned by
# SHA-256, booted one after another on an instrumented qemu by
# tools/build/pgo-train.mjs for PGO_GUEST seconds of guest time each.
#
# Expects BUILD and BSP_DIR (scripts/build-dirs.sh).

PGO_PRESETS_URL=https://git.siepatch.dev/api/v1/repos/siepatch/fullflashes/raw
PGO_FLASHES="$BUILD/pgo-flashes"
# every preset's boot to its idle home screen, and 15 s or more there
PGO_GUEST=40
# board, then each file and its SHA-256
PGO_TRAIN=(
  "siemens-cx70 CX70v56lg3.bin c09757db1e7ee6c47bfc09bd8e1aa7a8264d71da0969921e7fa92271b57612ff"
  "siemens-el71 EL71v41lg91.bin edd28e68f70071bbed4d25ee396a8d83cb54ee8f5cc2561a394695a68748abe0"
  "siemens-sl65 SL65v49lg1_TIM.bin f12958e9500d0e2eb6c7d20750d956037f8022c72b8930e7191f5ae2bdf8a6ee"
  "siemens-s75 S75v40lg1.bin ac28e7b1744c4413702f8be815f9d3fb0de51abb1ceb10b04b3f77530cd177d9"
  "lg-ke800 KE800v11b.bin 8393d82336bb380efcba2037844633682af0d3fc88af44c5ced05421dbd16137 KE800v11b.bin.cfi-efa c1c79e8f006ad6ceb119ef28e703ca643e5d9ba76fa3c1fc067fcea0935aeb6f"
  "lg-ke970 KE970v10d.bin 87ea47f6b1cf9dde68d34ad3567840fa53f4a06bf747ad5b77eb907b4e652e55 KE970v10d.bin.cfi-efa 55ba7207e818b6c30b2b3cdcc2d726a3baee76554fe98e56a88e5e85007df43f"
)
PGO_TOOL="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/tools/build/pgo-train.mjs"

# what a profile's key takes from the training: this file and the tool
pgo_train_id() {
  cat "${BASH_SOURCE[0]}" "$PGO_TOOL" | sha256sum | cut -c1-16
}

# pgo_train <qemu>: the presets fetched into PGO_FLASHES, then booted on
# <qemu>, an instrumented build or a wrapper running one
pgo_train() {
  local qemu=$1 train=() t sum out
  for t in "${PGO_TRAIN[@]}"; do
    set -- $t
    train+=("$1=$PGO_FLASHES/$2")
    shift
    while [ $# -gt 0 ]; do
      out="$PGO_FLASHES/$1" sum=$2
      shift 2
      if [ ! -f "$out" ] || ! echo "$sum  $out" | sha256sum -c --quiet >/dev/null 2>&1; then
        echo "downloading $PGO_PRESETS_URL/$(basename "$out")"
        mkdir -p "$PGO_FLASHES"
        curl -fL --retry 3 -o "$out.part" "$PGO_PRESETS_URL/$(basename "$out")"
        echo "$sum  $out.part" | sha256sum -c --quiet
        mv "$out.part" "$out"
      fi
    done
  done
  PMB887X_BSP_DIR="$BSP_DIR" node "$PGO_TOOL" --qemu "$qemu" --guest "$PGO_GUEST" "${train[@]}"
}
