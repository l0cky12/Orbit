#!/usr/bin/env bash
set -euo pipefail

here=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
# shellcheck source-path=SCRIPTDIR source=common.sh
source "$here/common.sh"

usage() {
  cat <<'TEXT'
Usage: verify-deb-install.sh [options] PACKAGE.deb

Checks the name, version, architecture, dependencies and files of a Skydocked
package without installing it.

Options:
  --install               Also install the package, check agentd, purge the
                          package and look for leftover files. Needs root. Use a
                          disposable machine, because apt also installs the
                          dependencies and they stay installed.
  --expect-name NAME      Default: skydocked, orbit or orbit-desktop.
  --expect-version VER    Default: any valid version.
  --expect-arch ARCH      Default: amd64.
  -h, --help              Show this text.

Exit codes: 0 passed, 1 failed, 2 wrong usage, 77 skipped.
TEXT
}

field() { dpkg-deb --field "$deb" "$1"; }

lists_package() { grep -qE "(^|[,|[:space:]])$2([[:space:](:,|]|$)" <<<"$1"; }

ships() { grep -qxF -- "$1" <<<"$paths"; }

check_metadata() {
  local error version arch depends file misplaced
  if ! error=$({ dpkg-deb --info "$deb" && dpkg-deb --contents "$deb"; } 2>&1 >/dev/null); then
    fail "dpkg-deb cannot read $deb: $error"
    finish
  fi
  package=$(field Package)
  version=$(field Version)
  arch=$(field Architecture)
  depends="$(field Pre-Depends), $(field Depends)"

  if [[ " ${expected_names[*]} " == *" $package "* ]]; then
    pass "name: $package"
  else
    fail "name: $package, expected one of: ${expected_names[*]}"
  fi
  if ! dpkg --validate-version "$version" >/dev/null 2>&1; then
    fail "version: '$version' is not a valid Debian version"
  elif [[ -n $expected_version && $version != "$expected_version" ]]; then
    fail "version: $version, expected $expected_version"
  else
    pass "version: $version"
  fi
  if [[ $arch == "$expected_arch" ]]; then
    pass "architecture: $arch"
  else
    fail "architecture: $arch, expected $expected_arch"
  fi

  note "dependencies: ${depends#, }"
  if lists_package "$depends" 'libwebkit2gtk-4\.1-0'; then
    pass 'depends on libwebkit2gtk-4.1-0'
  else
    fail 'does not depend on libwebkit2gtk-4.1-0, which the app needs to start'
  fi
  if lists_package "$depends" bubblewrap; then
    pass 'depends on bubblewrap'
  elif lists_package "$(field Recommends)" bubblewrap; then
    pass 'recommends bubblewrap'
  else
    fail 'does not depend on or recommend bubblewrap, which agentd needs for run_command'
  fi

  # Each line is: mode, owner, size, date, time, path, and for links the target.
  # The checks below know a folder by its last slash, which packages built by Tauri leave out.
  paths=$(dpkg-deb --contents "$deb" | sed -E -e '/^d/s/\/*$/\//' -e '/^l/s/ -> .*//' -e '/^h/s/ link to .*//' -e 's/^([^ ]+ +){5}//' -e 's/^\.?\/?/\//')
  note "files: $(grep -vc '/$' <<<"$paths" || true)"
  for file in /usr/bin/skydocked /usr/bin/orbit /usr/bin/agentd; do
    if ships "$file"; then pass "contains $file"; else fail "does not contain $file"; fi
  done
  if grep -qE '^/usr/share/applications/[^/]+\.desktop$' <<<"$paths"; then
    pass 'contains a desktop entry'
  else
    fail 'contains no desktop entry in /usr/share/applications'
  fi
  misplaced=$(grep -v '/$' <<<"$paths" | awk '!/^\/(usr|etc|opt)\// || /^\/usr\/local\//')
  if [[ -z $misplaced ]]; then
    pass 'puts files only in /usr, /etc and /opt'
  else
    fail "puts files where a package should not: ${misplaced//$'\n'/ }"
  fi
}

package_state() {
  # shellcheck disable=SC2016 # dpkg-query expands this, not the shell.
  dpkg-query --show --showformat='${db:Status-Status}' "$package" 2>/dev/null || true
}

installed_packages() {
  # shellcheck disable=SC2016 # dpkg-query expands this, not the shell.
  dpkg-query --show --showformat='${db:Status-Status} ${binary:Package}\n' | sed -n 's/^installed //p' | sort
}

exists() { [[ -e $1 || -L $1 ]]; }

# Finds what maintainer scripts and systemd create, which the package does not list.
skydocked_paths() {
  find /etc /usr /opt /var -xdev \( -name "*$package*" -o -name '*agentd*' -o -name '*agentctl*' -o -name '*l0cky12.Orbit*' \) 2>/dev/null | sort || true
}

purge() {
  purge_needed=false
  apt-get purge --yes "$package"
}

# shellcheck disable=SC2329 # The EXIT trap calls it.
clean_up() {
  if $purge_needed && [[ -n $(package_state) ]]; then
    note "removing $package after an early exit"
    purge || note "could not remove $package; run: apt-get purge $package"
  fi
}

check_install() {
  local path state named_before packages_before leftovers added health=0
  local -A existed=()

  state=$(package_state)
  if [[ -n $state && $state != not-installed ]]; then
    skip "$package is already on this machine ($state), and this test would purge it; nothing was changed"
  fi
  while IFS= read -r path; do
    exists "$path" || continue
    [[ $path == */ ]] || skip "$path already exists, and this test would replace and delete it; nothing was changed"
    existed[$path]=1
  done <<<"$paths"
  named_before=$(skydocked_paths)
  packages_before=$(installed_packages)

  export DEBIAN_FRONTEND=noninteractive
  purge_needed=true
  trap clean_up EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  # --no-remove stops apt from removing other packages to make room for this one.
  if apt-get install --yes --no-remove "$deb" && [[ $(package_state) == installed ]]; then
    pass "installed $package"
    SKYDOCKED_AGENTD=/usr/bin/agentd bash "$here/verify-agentd-health.sh" || health=$?
    case $health in
      0) pass 'the installed agentd is healthy' ;;
      "$EXIT_SKIP") note 'the health of the installed agentd was not checked' ;;
      *) fail 'the installed agentd is not healthy' ;;
    esac
  else
    fail "apt-get could not install $package"
  fi

  if purge && [[ $(package_state) =~ ^(not-installed)?$ ]]; then
    pass "purged $package"
  else
    fail "apt-get could not purge $package"
  fi

  leftovers=$(
    while IFS= read -r path; do
      if exists "$path" && [[ -z ${existed[$path]-} ]] && ! dpkg-query --search "${path%/}" >/dev/null 2>&1; then echo "$path"; fi
    done <<<"$paths"
    comm -13 <(echo "$named_before") <(skydocked_paths)
  )
  if [[ -z $leftovers ]]; then
    pass 'the purge left no files'
  else
    fail 'the purge left these files:'
    sort -u <<<"$leftovers" | sed 's/^/      /'
  fi

  added=$(comm -13 <(echo "$packages_before") <(installed_packages) | paste -sd ' ')
  if [[ -n $added ]]; then
    note "apt installed these dependencies, and they are still installed: $added"
  fi
}

install=false
expected_names=(skydocked orbit orbit-desktop)
expected_version=''
expected_arch=amd64
deb=''
package=''
paths=''
purge_needed=false
arguments=()

while (($# > 0)); do
  case $1 in
    -h | --help)
      usage
      exit 0
      ;;
    --install) install=true ;;
    --expect-name | --expect-version | --expect-arch)
      [[ -n ${2-} ]] || usage_error "$1 needs a value"
      case $1 in
        --expect-name) expected_names=("$2") ;;
        --expect-version) expected_version=$2 ;;
        --expect-arch) expected_arch=$2 ;;
      esac
      arguments+=("$1" "$2")
      shift
      ;;
    -*) usage_error "unknown option: $1" ;;
    *)
      [[ -z $deb ]] || usage_error 'give only one package'
      deb=$1
      ;;
  esac
  shift
done
[[ -n $deb ]] || usage_error 'give the path of a .deb file'
[[ -f $deb ]] || usage_error "there is no such file: $deb"
deb=$(realpath "$deb")

for tool in dpkg dpkg-deb; do
  command -v "$tool" >/dev/null || skip "$tool is not installed, and this check needs it"
done

check_metadata
$install || finish
if ((failures > 0)); then
  note 'not installing a package that failed the checks above'
  finish
fi
command -v apt-get >/dev/null || skip 'apt-get is not installed, and --install needs it'
if ((EUID != 0)); then
  note 'nothing was installed, because --install needs root. On a disposable machine, run:'
  printf '      sudo bash'
  printf ' %q' "$here/verify-deb-install.sh" --install "${arguments[@]}" "$deb"
  echo
  exit "$EXIT_SKIP"
fi
check_install
finish
