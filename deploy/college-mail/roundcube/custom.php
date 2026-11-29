<?php
// College webmail settings (loaded after the image's defaults).
$config['product_name'] = getenv('COLLEGE_NAME') ? getenv('COLLEGE_NAME') . ' Mail' : 'College Mail';
// Users sign in with their full address; "alice" alone also works.
$config['login_autocomplete'] = 2;
// Trust Caddy in front so login throttling and logs see the real client IP.
$config['proxy_whitelist'] = ['172.16.0.0/12', '10.0.0.0/8', '192.168.0.0/16'];
$config['use_https'] = true;
$config['session_lifetime'] = 60;
$config['ip_check'] = false;
// Link from the login screen to the sign-up page.
$config['support_url'] = '/signup/';
