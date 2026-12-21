# Production deployment

For the person installing the helpdesk on the hospital's server. Tick [deployment-checklist.md](deployment-checklist.md) as you go; day-to-day operation is in [operations.md](operations.md).

| Service  | Port on the server | Who can reach it                                                                       |
| -------- | ------------------ | -------------------------------------------------------------------------------------- |
| Frontend | 1009               | Staff, over HTTPS (through the server's reverse proxy, or directly: see step 3)        |
| Backend  | 2009               | The server itself only (`127.0.0.1`), for checks. Staff reach it through the frontend. |
| Database | 3009               | The server itself only (`127.0.0.1`), for administration                               |

Keep 2009 and 3009 closed in the firewall. HTTPS is required: browsers do not allow the microphone on a plain `http://` address.

## 1. What you need

- A Linux server with Docker Engine, the Compose plugin (2.24 or newer), Git, OpenSSL and GnuPG, and at least 3 GB of free memory.
- Ports 1009, 2009 and 3009 free (`ss -ltn`).
- The name `tms.mapims.edu.in` pointing to the server, and Certbot with its Nginx plugin for the certificate.
- The HR employee export (.xlsx or .csv).
- The production Sarvam key, and the Gemini and WATI keys if those features will be used. Text tickets work without any of them.

Start with an **empty database**. Do not copy the development database: it holds test tickets and accounts with passwords set during testing.

## 2. Copy the code and create the settings

```sh
cd /opt/voice-ticket-system            # the repository folder on the server
bash deploy/scripts/init-env.sh        # writes .env with new random secrets
nano .env                              # set DEFAULT_PASSWORD and the vendor keys
```

`.env` selects `compose.production.yaml`, so plain `docker compose` commands in this folder use the production setup. Where another document says `dc`, use `docker compose`.

- `APP_PUBLIC_URL` is the address staff open. It is already set to `https://tms.mapims.edu.in`.
- `DEFAULT_PASSWORD` is the first password of every imported employee. They must replace it before they can do anything else. Do not reuse the development one.
- The database passwords are applied only when the database is first created. Changing them later is described in operations.md, "Rotating secrets".

## 3. HTTPS: choose one

### A. Through the server's Nginx (the default)

Port 1009 then answers on `127.0.0.1` only, and Nginx provides HTTPS with a Let's Encrypt certificate. On 21 December 2026 `tms.mapims.edu.in` already pointed to a server running Nginx, but had no certificate of its own there: `https://` showed the certificate of another site.

First check that no other Nginx site uses the name (`sudo nginx -T | grep -n "tms.mapims.edu.in"` prints nothing). Then:

```sh
sudo cp deploy/nginx/tms.mapims.edu.in.conf /etc/nginx/sites-available/
sudo ln -s /etc/nginx/sites-available/tms.mapims.edu.in.conf /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d tms.mapims.edu.in --redirect
```

The other sites on the server are not changed. Certbot adds the certificate and the redirect from `http://` to the installed file, so do not copy the repository's file over it later.

### B. Directly on port 1009

Staff open `https://tms.mapims.edu.in:1009`. Put the certificate and key in `deploy/certs/` as `cert.pem` and `key.pem`, replace the "A" lines in `.env` with the "B" lines given there, set `APP_PUBLIC_URL` to the address with `:1009`, and open port 1009 in the firewall.

## 4. Start

```sh
docker compose up -d --build
docker compose ps -a                             # migrate: Exited (0); server and mongo: healthy
curl -s http://127.0.0.1:2009/health/ready       # the API and its database connection
```

## 5. First administrator

Type the password (12 or more characters) at the prompt, so that it does not stay in the shell history:

```sh
export BOOTSTRAP_ADMIN_ID=<employee ID>
read -rs BOOTSTRAP_ADMIN_PASSWORD && export BOOTSTRAP_ADMIN_PASSWORD
docker compose run --rm --no-deps -e BOOTSTRAP_ADMIN_ID -e BOOTSTRAP_ADMIN_PASSWORD server node src/bootstrap-admin.js
unset BOOTSTRAP_ADMIN_ID BOOTSTRAP_ADMIN_PASSWORD
```

Sign in at the public address and set up two-step sign-in when asked. Then make a second person an administrator, so that a lost phone can be reset.

## 6. Employees and departments, in this order

1. Remove test entries from the HR export (search the names for "test"); the import would give them working logins. Then open the **HR import** tab, upload the file, check the preview and commit.
2. Add the service departments and their categories:

   ```sh
   docker compose run --rm --no-deps server node src/seed.js seeds/example.json
   ```

3. Link the HR departments whose people staff each service department:

   ```sh
   docker compose run --rm --no-deps server node src/seed.js seeds/mapims-staff.json
   ```

4. Open **Exceptions**. **HIS / LIS support** has no staff yet, because no HR department matches it. Choose its staff on the **Departments & staff** page; until then its tickets wait for an administrator.

The order matters. If the service departments are added before the import, the import puts some people straight into the service department of the same name (Housekeeping, Pharmacy and others), and step 3 stops with "no other active department with code …".

## 7. Check

- `https://tms.mapims.edu.in/` opens without a certificate warning.
- An employee signs in with the default password, has to choose their own, and can then send a ticket by typing and by voice.
- From another computer, ports 2009 and 3009 do not answer.
- **Settings → System status** says "All queues are moving".

## 8. Backups

Set up the nightly backup, the off-site copy and one restore test before staff start using the helpdesk (operations.md, "Backup" and "Restore test"). The scripts use the production setup because `.env` selects it.

## Looking at the database

From your own computer, open a tunnel and connect to `127.0.0.1:3009` with the `MONGO_ROOT_USER` account from `.env`:

```sh
ssh -L 3009:127.0.0.1:3009 <user>@<server>
```

Do not edit data by hand. Master data changes go through the admin pages or the seeds, so that they are recorded.

## Updating

```sh
bash deploy/scripts/backup.sh          # with BACKUP_PASSPHRASE_FILE set, as in operations.md
git pull                               # or copy the new release over the folder, keeping .env
docker compose up -d --build
```

Never run `docker compose down -v`: `-v` deletes the database.
