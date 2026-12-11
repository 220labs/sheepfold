#!/bin/sh
# The owner's one-time setup for .github/workflows/marketplace.yml, which publishes to the VS Code
# Marketplace by Trusted Publishing (`vsce publish --oidc`; that file's header says why and cites
# vsce's source). Two halves, and this script does the first:
#   1. The GitHub environment the publish job runs in, `marketplace`, deploying from `main` only:
#      the Marketplace trusts any ref that runs a registered workflow, so the environment is what
#      keeps another branch from publishing. Made with `gh`; read before each write, so a second
#      run changes nothing.
#   2. The Trusted Publishing policy on the publisher, which only the publisher's owner can make
#      in a browser (no API is documented): printed at the end, field by field.
# No Azure, no token: nothing here reads or prints a secret.
#
#   sh scripts/marketplace-oidc.sh [--dry-run] [--repo <owner>/<name>]
#
# --dry-run runs only the reads (sign-in, admin rights, the environment as it stands) and prints
# each write instead of running it, quoted for any shell. --repo defaults to the public twin.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
repo=220labs/sheepfold
env_name=marketplace
workflow=marketplace.yml
dry=0
while [ $# -gt 0 ]; do
  case $1 in
    --dry-run) dry=1 ;;
    --repo) [ $# -ge 2 ] || { echo "marketplace-oidc.sh: --repo needs <owner>/<name>" >&2; exit 2; }; repo=$2; shift ;;
    --repo=*) repo=${1#--repo=} ;;
    -h|--help) sed -n '2,16p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "marketplace-oidc.sh: unknown argument $1 (--dry-run, --repo <owner>/<name>)" >&2; exit 2 ;;
  esac
  shift
done
case $repo in
  */*/*|/*|*/|'') echo "marketplace-oidc.sh: --repo is <owner>/<name>, got $repo" >&2; exit 2 ;;
  */*) ;;
  *) echo "marketplace-oidc.sh: --repo is <owner>/<name>, got $repo" >&2; exit 2 ;;
esac
owner=${repo%/*}
name=${repo#*/}
publisher=$(sed -n 's/^[[:space:]]*"publisher":[[:space:]]*"\([^"]*\)".*/\1/p' "$root/package.json" | head -n 1)
[ -n "$publisher" ] || { echo "marketplace-oidc.sh: no publisher in $root/package.json" >&2; exit 1; }

# One argument, quoted only when a shell would read it otherwise (zsh globs on `[`).
quote() {
  case $1 in
    *[!A-Za-z0-9_./:=@%+,-]*|'') printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")" ;;
    *) printf '%s' "$1" ;;
  esac
}
# A write: printed always, run unless --dry-run; gh's reply (the JSON written) is not shown.
write() {
  line=''
  for arg in "$@"; do line="$line${line:+ }$(quote "$arg")"; done
  if [ "$dry" = 1 ]; then echo "would run: $line"; else echo "+ $line"; "$@" >/dev/null; fi
}

command -v gh >/dev/null 2>&1 || { echo "marketplace-oidc.sh: gh is not on PATH (https://cli.github.com)" >&2; exit 1; }
# Only the active github.com login: a bare `gh auth status` fails on any account's problem, on any host.
gh auth status --active --hostname github.com >/dev/null 2>&1 ||
  { echo "marketplace-oidc.sh: gh is not signed in to github.com (gh auth login, as an admin of $repo), or is older than 2.57, which has no \`auth status --active\`" >&2; exit 1; }
# gh's stderr is kept apart from each value read below: with GH_DEBUG set it logs every request
# there, even on success; it is shown only when the read fails.
err=$(mktemp "${TMPDIR:-/tmp}/marketplace-oidc.XXXXXX")
trap 'rm -f "$err"' EXIT
# A failed read is not "not an admin": a 5xx or a rate limit says so with gh's own reason.
# Pin every API call too: GH_HOST may otherwise send reads and writes to an enterprise host.
admin=$(gh api --hostname github.com "repos/$repo" --jq .permissions.admin 2>"$err") ||
  { echo "marketplace-oidc.sh: could not read $repo: $(cat "$err")" >&2; exit 1; }
[ "$admin" = true ] || { echo "marketplace-oidc.sh: gh's login is not an admin of $repo; environments need admin" >&2; exit 1; }

# 1. The environment: absent (404) or allowing more than custom branch policies → (re)made. Any other
# failure stops here: a 5xx read as "absent" would PUT over an environment that exists.
if ! custom=$(gh api --hostname github.com "repos/$repo/environments/$env_name" --jq '.deployment_branch_policy.custom_branch_policies // false' 2>"$err"); then
  case $(cat "$err") in
    *'HTTP 404'*) custom=absent ;;
    *) echo "marketplace-oidc.sh: could not read environment $env_name on $repo: $(cat "$err")" >&2; exit 1 ;;
  esac
fi
if [ "$custom" = true ]; then
  echo "ok: environment $env_name on $repo deploys from custom branch policies"
else
  [ "$custom" = absent ] && echo "environment $env_name on $repo: absent, creating it" ||
    echo "environment $env_name on $repo: deploys from any branch or protected ones, narrowing it"
  write gh api --hostname github.com -X PUT "repos/$repo/environments/$env_name" \
    -F 'deployment_branch_policy[protected_branches]=false' \
    -F 'deployment_branch_policy[custom_branch_policies]=true'
fi

# The branch policy: main, once. Any other policy stops setup, never removed: it may be the owner's.
# A dry run that would have made or narrowed the environment reads none: until custom policies are
# on, GitHub's branch-policy endpoints may answer 404.
if [ "$custom" != true ] && [ "$dry" = 1 ]; then
  policies=''
else
  policies=$(gh api --hostname github.com --paginate "repos/$repo/environments/$env_name/deployment-branch-policies" \
    --jq '.branch_policies[] | "\(.type // "branch"):\(.name)"' 2>"$err") ||
    { echo "marketplace-oidc.sh: could not read $env_name's branch policies on $repo: $(cat "$err")" >&2; exit 1; }
fi
others=$(printf '%s\n' "$policies" | grep -vx 'branch:main' | grep -v '^$' || true)
if [ -n "$others" ]; then
  echo "marketplace-oidc.sh: $env_name allows refs besides branch:main; setup is incomplete:" >&2
  printf '%s\n' "$others" | sed 's/^/  /' >&2
  echo "  review and remove them in GitHub → $repo → Settings → Environments → $env_name, then rerun" >&2
  exit 1
fi
if printf '%s\n' "$policies" | grep -qx 'branch:main'; then
  echo "ok: $env_name deploys from main"
else
  write gh api --hostname github.com -X POST "repos/$repo/environments/$env_name/deployment-branch-policies" \
    -f name=main -f type=branch
fi

# 2. The Marketplace half, by hand.
cat <<EOF

Now the Marketplace, signed in as the Microsoft account that owns the $publisher publisher:
  https://marketplace.visualstudio.com/manage/publishers/$publisher
  → Trusted Publishing → Create, with exactly:
      Policy name       $name release ($workflow)
      Repository owner  $owner
      Repository        $name
      Workflow          $workflow
      Environment       $env_name
  → Create. The policy has no branch field: the $env_name environment above is what holds
  publishing to main. Then, on a release: gh workflow run $workflow --repo $repo --ref main
EOF
[ "$dry" = 1 ] && echo "(dry run: nothing above was written)"
exit 0
