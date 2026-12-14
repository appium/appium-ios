/**
 * Copyright (c) 2015-present, Facebook, Inc.
 * All rights reserved.
 *
 * This source code is licensed under the BSD-style license found in the
 * LICENSE file in the root directory of this source tree.
 */

#import "FBTableDataSource.h"

@interface FBTableDataSource ()
@property (nonatomic, weak) IBOutlet UITableViewController *tableController;
@end

@implementation FBTableDataSource

- (IBAction)showAlert:(id)sender
{
  UIAlertController *alert = [UIAlertController alertControllerWithTitle:@"Table alert"
                                                                 message:nil
                                                          preferredStyle:UIAlertControllerStyleAlert];
  [alert addAction:[UIAlertAction actionWithTitle:@"Dismiss" style:UIAlertActionStyleDefault handler:nil]];
  [self.tableController presentViewController:alert animated:YES completion:nil];
}

- (NSUInteger)count
{
  return 100;
}

- (NSString *)textForElementAtIndex:(NSInteger)index
{
  return [NSString stringWithFormat:@"%ld", (long)index];
}

- (NSInteger)tableView:(UITableView *)tableView numberOfRowsInSection:(NSInteger)section
{
  return self.count;
}

- (UITableViewCell *)tableView:(UITableView *)tableView cellForRowAtIndexPath:(NSIndexPath *)indexPath
{
  UITableViewCell *cell = [tableView dequeueReusableCellWithIdentifier:@"Cell" forIndexPath:indexPath];
  cell.textLabel.text = [self textForElementAtIndex:indexPath.row];
  return cell;
}

@end
