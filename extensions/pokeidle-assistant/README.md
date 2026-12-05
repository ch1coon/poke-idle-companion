# PokeIdle Assistant 0.3.0

Compatível com Firefox e Opera GX (Chromium).

## Novidades
- Aba Pokémon tenta ler automaticamente o texto do painel “Em campo” visível no PokeIdle e detectar nome e nível.
- Botão para solicitar nova leitura.
- Itens exibidos em cartões; clicar no cartão alterna seleção com destaque verde discreto.
- Poké Ball, Great Ball, Super Ball, Ultra Ball, Master Ball, Potion, Super Potion, Hyper Potion, Ultimate Potion, Revive, Max Revive e Full Restore.
- Itens personalizados podem ser adicionados.
- Cada item tem limite mínimo e quantidade-alvo.
- As configurações são salvas automaticamente; um item só entra na compra automática quando sua quantidade-alvo é maior que zero, sem exigir seleção manual do cartão.
- A compra automática não depende mais de um interruptor global: alvo maior que zero ativa o item, e alvo zero desativa.
- A aba Pokémon foi removida; a leitura necessária para o ranking de Hunts continua sendo feita automaticamente em segundo plano.
- Os cartões de itens usam os ícones oficiais do jogo quando disponíveis.
- O catálogo inclui Small, Great, Ultra, Hyper, Ultimate e Golden Potion, com os ícones oficiais; o preço e ID da Golden Potion são resolvidos pelo catálogo enviado pelo jogo.
- As configurações são separadas por container do Firefox quando essa informação está disponível; no Opera GX, cada perfil mantém seus próprios itens, limites, estoque e Pokémon ativo.
- A aba Hunts exibe uma tabela própria da extensão, alimentada pelo motor oficial do `/hunt` do PokéIdle Guide em segundo plano.
- A compra automática pode ser ativada na aba Itens; poções, Poké Balls e Revives usam o catálogo e o protocolo do jogo para comprar diretamente sem abrir a tela Market, com aviso no jogo contendo item, quantidade e valor. O Market permanece como fallback se o catálogo não estiver disponível.

## Limitações importantes
A leitura atual é heurística e só consegue extrair texto visível no painel “Em campo”. Não garante IV, qualidade, potência ou stats completos. Para isso, abra a ficha detalhada do Pokémon ou use a exportação do jogo e envie uma captura/resultado para ajustar o parser.
A compra automática usa o protocolo interno `shop.buy` e os IDs/preços enviados pelo catálogo do servidor. Se o site alterar o protocolo ou a conexão WebSocket não estiver disponível, a compra direta é interrompida sem enviar uma compra ambígua; o Market só é usado como fallback.
O ranking da aba Hunts depende do motor e dos dados atuais do PokéIdle Guide. A ficha detalhada precisa estar aberta para que IVs, potência, qualidade e stats sejam enviados; nenhuma troca de hunt é feita automaticamente.

Os nomes adicionais de itens são uma lista inicial configurável; confirme no jogo quais existem na sua conta.

## Instalação
1. Extraia o ZIP.
2. Opera GX: abra `opera://extensions`.
3. Ative o “Modo de desenvolvedor”.
4. Clique em “Carregar sem compactação” e selecione a pasta que contém o `manifest.json`.
5. Atualize a aba do PokeIdle (Ctrl+F5).
6. Abra a extensão pelo ícone de extensões.

No Firefox, use `about:debugging#/runtime/this-firefox` e carregue o mesmo `manifest.json` como extensão temporária.
