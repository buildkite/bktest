set -eu
echo '--- Install pytest and build bktest'
apt-get update -qq
apt-get install -y -qq python3-venv
python3 -m venv /tmp/demo-env
source /tmp/demo-env/bin/activate
pip install -q ./test-collector-python
go build -buildvcs=false -o /tmp/demo-env/bin/bktest ./cmd/bktest
cd .buildkite/demo
echo '+++ Checkout demo: two intentional failures, one pass and one skip'
exec python run.py "$1"
