# Mounts the data disk, formatting it only when it is blank.
# Never formats because of an error: a wrong guess here deletes the database.
# Plain bash, no Terraform template syntax, so test/prepare-disk.test.js can run it.

# Usage: prepare_disk <disk> <mount point> <seconds to wait for the disk>
prepare_disk() {
  local disk=$1 mnt=$2 wait=$3

  # At boot the disk can show up a little after the script starts.
  local waited=0
  until [ -e "$disk" ] || [ "$waited" -ge "$wait" ]; do
    sleep 1
    waited=$((waited + 1))
  done
  if [ ! -e "$disk" ]; then
    echo "prepare_disk: $disk not found after $wait s" >&2
    return 1
  fi

  # A disk we can't read must not be mistaken for a blank one.
  if ! dd if="$disk" of=/dev/null bs=4096 count=1 status=none; then
    echo "prepare_disk: cannot read $disk" >&2
    return 1
  fi

  # blkid exit codes: 0 = filesystem found, 2 = nothing found, others = error.
  local rc=0
  blkid -p "$disk" >/dev/null 2>&1 || rc=$?
  case "$rc" in
    0) ;;
    2) mkfs.ext4 -F "$disk" ;;
    *)
      echo "prepare_disk: blkid failed with exit code $rc, not formatting $disk" >&2
      return 1
      ;;
  esac

  mkdir -p "$mnt"
  mountpoint -q "$mnt" || mount -o discard,defaults "$disk" "$mnt"
  chown 1000:1000 "$mnt"
}
